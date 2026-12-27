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
      return 'silence, to try the timing';
    case 'say':
      return entry.voice === null ? 'the Mac voice' : `the Mac voice ${quoted(entry.voice)}`;
    case 'elevenlabs':
      return `the ElevenLabs voice ${quoted(entry.voice ?? '')}`;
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
      return { view: { state: 'matches', message: `The audio speaks these words.${damage}`, clip }, clip: checked.clip };
    }
    if (checked.issue.code === 'narration_changed') {
      return { view: { state: 'outdated', message: 'The audio speaks earlier words of this scene.', clip }, clip: undefined };
    }
    return { view: { state: 'unusable', message: checked.issue.message, clip }, clip: undefined };
  }
  return { problem, entries, audioOf };
}
