// Finds recordings that do not belong to the words a scene has now. A file that a person puts in
// voice/ counts as recorded for the present words: putting it there says so. A take is different:
// the program put it there, and takes.json knows its words. When the words change afterwards, a
// voice run must not take it for a recording of the new ones; only the person can say that it still
// fits, by choosing the take again.
import type { VideoPlan } from '../../../../packages/contracts/src/video-plan.ts';
import { filesDriver } from './files-driver.ts';
import { canNameFiles, earlierEntries } from './produce-voice.ts';
import { isTakeOfOtherWords, readTakes } from './takes.ts';
import { hasNarration, inspectClip, narrationSha256 } from './voice-file.ts';
import type { VoiceEntry } from './voice-file.ts';
import { recordingForOtherWords, takesFileUnusable } from './voice-issues.ts';
import type { VoiceIssue } from './voice-issues.ts';

interface UsedRecording {
  sceneId: string;
  narration: string;
  file: string;
  sha256: string;
}

// The recordings in voice/ that a voice run would use. Whatever else is wrong with one, the run
// itself says.
async function findRecordings(realJobFolder: string, plan: VideoPlan): Promise<UsedRecording[]> {
  const recordings: UsedRecording[] = [];
  for (const scene of plan.scenes.filter((one) => hasNarration(one) && canNameFiles(one, plan))) {
    const narration = scene.narration.text;
    const found = await filesDriver().produce({ sceneId: scene.id, narration, plannedSeconds: scene.duration, realJobFolder });
    if (found.status === 'refused') {
      continue;
    }
    const inspected = await inspectClip(realJobFolder, scene.id, found.file);
    if ('sha256' in inspected) {
      recordings.push({ sceneId: scene.id, narration, file: found.file, sha256: inspected.sha256 });
    }
  }
  return recordings;
}

// voice.json says already that this recording is used for the present words.
function isAccepted(recording: UsedRecording, entry: VoiceEntry | undefined): boolean {
  return entry?.driver === 'files' && entry.sha256 === recording.sha256 && entry.narration_sha256 === narrationSha256(recording.narration);
}

// Asked before a run that uses recordings, so that nothing is sent or written.
export async function findRecordingsForOtherWords(realJobFolder: string, plan: VideoPlan): Promise<VoiceIssue[]> {
  const earlier = await earlierEntries(realJobFolder);
  const recordings = await findRecordings(realJobFolder, plan);
  const undecided = recordings.filter((recording) => !isAccepted(recording, earlier.get(recording.sceneId)));
  if (undecided.length === 0) {
    return [];
  }
  const takesRead = await readTakes(realJobFolder);
  if ('problem' in takesRead) {
    // Any of them could be such a take.
    return [takesFileUnusable(takesRead.problem)];
  }
  const forOtherWords = undecided.filter(({ sceneId, narration, sha256 }) => isTakeOfOtherWords(takesRead.takes, sceneId, narration, sha256));
  return forOtherWords.map((recording) => recordingForOtherWords(recording.sceneId, recording.file));
}
