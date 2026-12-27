// Whether each scene's audio still speaks the words of plan.json. The rules are those of
// `render`, which refuses audio of other words: checkEntry in voice-file.ts.
import { quoted } from '../../packages/contracts/src/printable-text.ts';
import type { Scene, VideoPlan } from '../../packages/contracts/src/video-plan.ts';
import type { SceneClip } from '../../packages/render/src/scene-timing.ts';
import { resolveJobFile } from '../media-executor/src/job-files.ts';
import { checkEntry, hasNarration, readVoiceEntries } from '../media-executor/src/voice/voice-file.ts';
import type { VoiceEntry } from '../media-executor/src/voice/voice-file.ts';
import type { JobFileList } from './job-file-list.ts';
import type { AudioView } from './script-types.ts';

export interface SceneAudio {
  view: AudioView;
  // Set only when `render` would use it.
  clip: SceneClip | undefined;
}

export interface PlanAudio {
  // Set when voice.json as a whole cannot be used; no scene then counts as having audio.
  problem: string | null;
  entries: VoiceEntry[];
  audioOf(scene: Scene): Promise<SceneAudio>;
}

function madeBy(entry: VoiceEntry): string {
  switch (entry.driver) {
    case 'files':
      return 'your own recording';
    case 'silence':
      return 'silent';
    case 'say':
      return entry.voice === null ? 'the Mac voice' : `the Mac voice ${quoted(entry.voice)}`;
    case 'elevenlabs':
      return `the ElevenLabs voice ${quoted(entry.voice ?? '')}`;
  }
}

// What audio made for the present words is. Only a voice that was given the words is said to match.
function fittingAudio(driver: VoiceEntry['driver']): Pick<AudioView, 'state' | 'message'> {
  switch (driver) {
    case 'silence':
      return { state: 'silent', message: 'Silence, timed for these words. Nobody says them.' };
    case 'files':
      return { state: 'recorded', message: 'This is your own recording, made for these words. The editor cannot hear whether it says them.' };
    default:
      return { state: 'matches', message: 'The audio was made from these words.' };
  }
}

function outdatedMessage(driver: VoiceEntry['driver']): string {
  switch (driver) {
    case 'silence':
      return 'This silence was timed for earlier words of this scene.';
    case 'files':
      return 'Your recording was made for earlier words of this scene.';
    default:
      return 'The audio speaks earlier words of this scene.';
  }
}

async function playableClip(entry: VoiceEntry, realJobFolder: string, files: JobFileList): Promise<AudioView['clip']> {
  const url = files.addClip(entry.file, entry.sha256);
  // Asked only after addClip has found the path safe.
  const isThere = url !== null && typeof (await resolveJobFile(realJobFolder, entry.file)) !== 'string';
  return isThere ? { url, seconds: entry.duration_ms / 1000, madeBy: madeBy(entry) } : null;
}

function withoutEntry(scene: Scene): AudioView {
  if (!hasNarration(scene)) {
    return { state: 'no_words', message: 'This scene has no words, so it is silent.', clip: null };
  }
  return { state: 'none', message: 'No audio yet.', clip: null };
}

export async function readPlanAudio(realJobFolder: string, plan: VideoPlan, files: JobFileList): Promise<PlanAudio> {
  const read = await readVoiceEntries(realJobFolder);
  const problem = read !== null && 'issue' in read ? read.issue.message : null;
  const entries = read !== null && 'entries' in read ? read.entries : [];
  const entryOf = new Map(entries.map((entry) => [entry.scene_id, entry]));
  const narrations = new Map(plan.scenes.map((scene) => [scene.id, scene.narration.text]));

  async function audioOf(scene: Scene): Promise<SceneAudio> {
    const entry = entryOf.get(scene.id);
    if (entry === undefined) {
      return { view: withoutEntry(scene), clip: undefined };
    }
    const clip = await playableClip(entry, realJobFolder, files);
    const checked = await checkEntry(entry, realJobFolder, narrations);
    if ('clip' in checked) {
      const damage = entry.maybe_damaged === true ? ' The file may be damaged: listen to it to the end.' : '';
      const { state, message } = fittingAudio(entry.driver);
      return { view: { state, message: `${message}${damage}`, clip }, clip: checked.clip };
    }
    if (checked.issue.code === 'narration_changed') {
      return { view: { state: 'outdated', message: outdatedMessage(entry.driver), clip }, clip: undefined };
    }
    return { view: { state: 'unusable', message: checked.issue.message, clip }, clip: undefined };
  }
  return { problem, entries, audioOf };
}
