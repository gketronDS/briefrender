// The cost record of a paid voice run, beside plan-cost.json: voice-cost.json describes the
// latest run, and voice-cost-history.jsonl keeps one line for every run.
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import type { SpeechCallRecord } from '../../media-executor/src/voice/elevenlabs/paid-run.ts';
import type { VoicePreview } from '../../media-executor/src/voice/elevenlabs/preview.ts';
import { SPEECH_PRICES } from '../../media-executor/src/voice/elevenlabs/prices.ts';
import { appendJsonLine, fileSystemError } from './plan-files.ts';

export const VOICE_COST_FILE = 'voice-cost.json';
const VOICE_COST_HISTORY_FILE = 'voice-cost-history.jsonl';

// 'in_progress' is left standing only when the program was killed.
export type VoiceRunOutcome = 'in_progress' | 'ok' | 'failed' | 'interrupted';

export function charactersWithOutcome(records: readonly SpeechCallRecord[], outcomes: SpeechCallRecord['outcome'][]): number {
  return records.filter((record) => outcomes.includes(record.outcome)).reduce((sum, record) => sum + record.characters, 0);
}

// The service reports no price with a reply, so every cost here is the listed price.
function costJson(preview: VoicePreview, records: readonly SpeechCallRecord[], outcome: VoiceRunOutcome) {
  const cost = (characters: number): number => (characters * preview.usdPer1000Characters) / 1000;
  return {
    service: 'elevenlabs',
    voice: preview.voice,
    model: preview.model,
    prices: { source: SPEECH_PRICES.source, read_on: SPEECH_PRICES.readOn, usd_per_1000_characters: preview.usdPer1000Characters },
    approved: { digest: preview.digest, max_requests: preview.requests, max_characters: preview.characters, max_cost_usd: preview.maxCostUsd },
    outcome,
    cost_of_saved_clips_usd: cost(charactersWithOutcome(records, ['saved'])),
    // Requests with no saved clip that may still have been billed.
    possible_further_cost_usd: cost(charactersWithOutcome(records, ['uncertain', 'waiting'])),
    requests: records.map((record) => ({ scene_id: record.sceneId, characters: record.characters, outcome: record.outcome, reason: record.reason })),
  };
}

export async function writeVoiceCost(folder: string, preview: VoicePreview, records: readonly SpeechCallRecord[], outcome: VoiceRunOutcome): Promise<void> {
  const cost = costJson(preview, records, outcome);
  await writeFileAtomically(join(folder, VOICE_COST_FILE), JSON.stringify(cost, null, 2) + '\n');
  if (outcome !== 'in_progress') {
    await appendJsonLine(join(folder, VOICE_COST_HISTORY_FILE), cost);
  }
}

// A program that was killed left a record that says 'in_progress', perhaps with a request that was
// paid for. It goes into the history before the next run replaces it.
export async function keepRecordOfKilledRun(folder: string): Promise<void> {
  let earlier: unknown;
  try {
    earlier = JSON.parse(await readFile(join(folder, VOICE_COST_FILE), 'utf8'));
  } catch {
    // No earlier run, or a file that this program did not write.
    return;
  }
  const wasKilled = typeof earlier === 'object' && earlier !== null && 'outcome' in earlier && earlier.outcome === 'in_progress';
  if (wasKilled) {
    await appendJsonLine(join(folder, VOICE_COST_HISTORY_FILE), earlier);
  }
}

// True when the history is a link: adding a line would then write somewhere else.
export async function costHistoryIsLink(folder: string): Promise<boolean> {
  try {
    return (await lstat(join(folder, VOICE_COST_HISTORY_FILE))).isSymbolicLink();
  } catch (error) {
    if (fileSystemError(error)?.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}
