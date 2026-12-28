// The cost record of a paid voice run, beside plan-cost.json: voice-cost.json describes the
// latest run, and voice-cost-history.jsonl keeps one line for every run.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import type { SpeechCallRecord } from '../../media-executor/src/voice/elevenlabs/paid-run.ts';
import type { VoicePreview } from '../../media-executor/src/voice/elevenlabs/preview.ts';
import { SPEECH_PRICES } from '../../media-executor/src/voice/elevenlabs/prices.ts';
import { appendJsonLine } from './plan-files.ts';

export const VOICE_COST_FILE = 'voice-cost.json';
export const VOICE_COST_HISTORY_FILE = 'voice-cost-history.jsonl';

// 'in_progress' is left standing only when the program was killed.
export type VoiceRunOutcome = 'in_progress' | 'ok' | 'failed' | 'interrupted';

export function charactersWithOutcome(records: readonly SpeechCallRecord[], outcomes: SpeechCallRecord['outcome'][]): number {
  return records.filter((record) => outcomes.includes(record.outcome)).reduce((sum, record) => sum + record.characters, 0);
}

// The service reports no price in dollars, so every cost here is the listed price. What it does
// report stands beside it for comparison, as `reported_character_cost`.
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
    requests: records.map((record) => ({
      scene_id: record.sceneId,
      characters: record.characters,
      outcome: record.outcome,
      reason: record.reason,
      reported_character_cost: record.reportedCharacterCost,
    })),
  };
}

export async function writeVoiceCost(folder: string, preview: VoicePreview, records: readonly SpeechCallRecord[], outcome: VoiceRunOutcome): Promise<void> {
  const cost = costJson(preview, records, outcome);
  await writeFileAtomically(join(folder, VOICE_COST_FILE), JSON.stringify(cost, null, 2) + '\n');
  if (outcome !== 'in_progress') {
    await appendJsonLine(join(folder, VOICE_COST_HISTORY_FILE), cost);
  }
}

async function historyLines(folder: string): Promise<string[]> {
  try {
    return (await readFile(join(folder, VOICE_COST_HISTORY_FILE), 'utf8')).split('\n');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

// The latest record can be missing from the history: the program was killed, or the line could
// not be written. It may hold a request that was billed, so it goes into the history before the
// next run replaces it.
export async function keepEarlierRecord(folder: string): Promise<void> {
  let earlier: unknown;
  try {
    earlier = JSON.parse(await readFile(join(folder, VOICE_COST_FILE), 'utf8'));
  } catch {
    // No earlier run, or a file that this program did not write.
    return;
  }
  const isRecord = typeof earlier === 'object' && earlier !== null && 'outcome' in earlier;
  // A run writes the same record to both files, so its line is found as it is.
  if (isRecord && !(await historyLines(folder)).includes(JSON.stringify(earlier))) {
    await appendJsonLine(join(folder, VOICE_COST_HISTORY_FILE), earlier);
  }
}
