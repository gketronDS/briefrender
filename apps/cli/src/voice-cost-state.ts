// What earlier paid voice runs left on record, read before a new one. It serves two purposes.
// Its digest is part of the preview's digest: every run that sends anything changes the record
// first, so an approval fits only once. And it tells which scenes may already have been billed
// although their audio never arrived.
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { fileSystemError } from './plan-files.ts';
import { VOICE_COST_FILE, VOICE_COST_HISTORY_FILE } from './voice-cost.ts';

// One run of 60 scenes takes about 8 KB.
const MAX_BYTES = 20_000_000;

const RunSchema = z.object({
  requests: z.array(z.object({ scene_id: z.string(), outcome: z.enum(['waiting', 'not_sent', 'saved', 'refused', 'uncertain']) })),
});
type RecordedRun = z.output<typeof RunSchema>;

export interface VoiceCostState {
  digest: string;
  // The scenes whose last request with an unknown end was not followed by saved audio.
  possiblyBilled: ReadonlySet<string>;
  // The files of which some part is not a cost record.
  unreadableFiles: string[];
}

// The file's text, null when there is none, or a sentence saying why it cannot be used.
async function readCostText(folder: string, name: string): Promise<{ text: string | null } | { problem: string }> {
  const path = join(folder, name);
  try {
    // lstat, so a link is refused: adding a line to it would write somewhere else.
    const status = await lstat(path);
    if (!status.isFile() || status.size > MAX_BYTES) {
      return { problem: `${name} is not a plain file of at most 20 MB, so what was sent before is not known. Nothing was sent. Move it away, then check your ElevenLabs usage.` };
    }
    return { text: await readFile(path, 'utf8') };
  } catch (error) {
    const problem = fileSystemError(error);
    if (problem === null) throw error;
    return problem.code === 'ENOENT' ? { text: null } : { problem: `${name} cannot be read (${problem.code}), so what was sent before is not known. Nothing was sent.` };
  }
}

function parseRun(text: string): RecordedRun | null {
  try {
    const parsed = RunSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// `runs` in the order of time. A refused request leaves an earlier doubt standing.
function scenesInDoubt(runs: RecordedRun[]): Set<string> {
  const inDoubt = new Set<string>();
  for (const { scene_id: sceneId, outcome } of runs.flatMap((run) => run.requests)) {
    if (outcome === 'uncertain' || outcome === 'waiting') {
      inDoubt.add(sceneId);
    } else if (outcome === 'saved') {
      inDoubt.delete(sceneId);
    }
  }
  return inDoubt;
}

export async function readVoiceCostState(folder: string): Promise<{ state: VoiceCostState } | { problem: string }> {
  const history = await readCostText(folder, VOICE_COST_HISTORY_FILE);
  if ('problem' in history) {
    return history;
  }
  const latest = await readCostText(folder, VOICE_COST_FILE);
  if ('problem' in latest) {
    return latest;
  }

  const historyRuns = (history.text ?? '').split('\n').filter((line) => line !== '').map(parseRun);
  // The latest run comes last. It is usually in the history as well, which changes nothing.
  const latestRuns = latest.text === null ? [] : [parseRun(latest.text)];
  const unreadableFiles = [
    ...(historyRuns.includes(null) ? [VOICE_COST_HISTORY_FILE] : []),
    ...(latestRuns.includes(null) ? [VOICE_COST_FILE] : []),
  ];
  const runs = [...historyRuns, ...latestRuns].filter((run) => run !== null);
  // As JSON, so that a missing file differs from an empty one and the two cannot run together.
  const digest = createHash('sha256').update(JSON.stringify([history.text, latest.text])).digest('hex');
  return { state: { digest, possiblyBilled: scenesInDoubt(runs), unreadableFiles } };
}
