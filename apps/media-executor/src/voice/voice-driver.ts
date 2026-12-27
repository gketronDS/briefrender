// What every source of narration audio looks like to the rest of the voice step.
//
// The paid voice, elevenlabs, is a VoiceDriver too, but only one that finds clips already paid
// for (elevenlabs/saved-clips.ts). Naming it sends nothing: like `plan`, the voice command first
// shows a preview with a digest, and sends only when the same digest comes back with
// --confirm-cost, through a guard that holds the run to what was approved.
import type { VoiceIssue } from './voice-issues.ts';

export type VoiceDriverName = 'say' | 'files' | 'silence' | 'elevenlabs';

export interface VoiceRequest {
  // Checked by the caller: it is safe as a file name.
  sceneId: string;
  narration: string;
  // The plan's estimate; may be unusable, since it comes from a file.
  plannedSeconds: number;
  realJobFolder: string;
}

// `timingFile` holds when each word is spoken (clip-record.ts).
export type VoiceClipResult = { status: 'ready'; file: string; timingFile?: string } | { status: 'refused'; issue: VoiceIssue };

export interface VoiceDriver {
  name: VoiceDriverName;
  // The voice name recorded in voice.json, or null when the driver has no choice of voice.
  voice: string | null;
  // Only a paid voice has one.
  model?: string;
  // True when produce only looks for a file the user made. Looking is free, so it is done for
  // every scene on every run: a second recording may have appeared since.
  findsExistingFile: boolean;
  // Makes or finds one scene's audio file, and gives its path relative to the job folder.
  produce(request: VoiceRequest): Promise<VoiceClipResult>;
}

export function refused(issue: VoiceIssue): { status: 'refused'; issue: VoiceIssue } {
  return { status: 'refused', issue };
}
