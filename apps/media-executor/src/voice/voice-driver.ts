// What every source of narration audio looks like to the rest of the voice step.
//
// A PAID VOICE PROVIDER WOULD GO HERE, as one more VoiceDriver beside say, files and silence.
// It must not be reachable by naming it alone. Like `plan`, the voice command would first show
// a preview (which scenes, how many characters, the most it can cost) with a digest of that
// preview, and construct the driver only when the person passes the same digest back with
// --confirm-cost; the requests would then go through a spending guard with that maximum.
import type { VoiceIssue } from './voice-issues.ts';

export type VoiceDriverName = 'say' | 'files' | 'silence';

export interface VoiceRequest {
  // Checked by the caller: it is safe as a file name.
  sceneId: string;
  narration: string;
  // The plan's estimate; may be unusable, since it comes from a file.
  plannedSeconds: number;
  realJobFolder: string;
}

export type VoiceClipResult = { status: 'ready'; file: string } | { status: 'refused'; issue: VoiceIssue };

export interface VoiceDriver {
  name: VoiceDriverName;
  // The voice name recorded in voice.json, or null when the driver has no choice of voice.
  voice: string | null;
  // True when produce only looks for a file the user made. Looking is free, so it is done for
  // every scene on every run: a second recording may have appeared since.
  findsExistingFile: boolean;
  // Makes or finds one scene's audio file, and gives its path relative to the job folder.
  produce(request: VoiceRequest): Promise<VoiceClipResult>;
}

export function refused(issue: VoiceIssue): { status: 'refused'; issue: VoiceIssue } {
  return { status: 'refused', issue };
}
