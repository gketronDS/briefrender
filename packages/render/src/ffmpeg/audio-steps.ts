// The audio half of the run: which clip plays in which scene, and the filters that place it.
// Every scene gets exactly its own number of samples (its clip padded with silence, or trimmed),
// so joining the scenes puts each clip on its scene's first frame with no drift.
import type { RenderManifest } from '../../../contracts/src/render-manifest.ts';

export const AUDIO_ENCODER = 'aac';

export type ClipDemuxer = 'wav' | 'mov' | 'mp3' | 'aiff';

// FFmpeg otherwise guesses a file's format from its content, and some formats (playlists) name
// other files to open. The reader is therefore fixed by the file's extension.
const DEMUXER_BY_EXTENSION: ReadonlyMap<string, ClipDemuxer> = new Map([
  ['.wav', 'wav'],
  ['.m4a', 'mov'],
  ['.mp3', 'mp3'],
  ['.aiff', 'aiff'],
]);

export const CLIP_EXTENSIONS: readonly string[] = [...DEMUXER_BY_EXTENSION.keys()];

// Null when the path does not end in one of CLIP_EXTENSIONS (in either letter case).
export function demuxerForClip(path: string): ClipDemuxer | null {
  const lastDot = path.lastIndexOf('.');
  const extension = lastDot === -1 ? '' : path.slice(lastDot).toLowerCase();
  return DEMUXER_BY_EXTENSION.get(extension) ?? null;
}

export interface AudioPlan {
  sampleRate: number;
  channels: number;
  bitrateKbps: number;
  // Job-relative; clip i is input (number of pictures + i).
  clips: { path: string; demuxer: ClipDemuxer }[];
  // One per scene, in order. A null clipIndex is a silent scene.
  scenes: { samples: number; clipIndex: number | null }[];
}

export function lowerAudio(manifest: RenderManifest): AudioPlan | null {
  const track = manifest.audio_track;
  if (track === undefined) {
    return null;
  }
  // 48000 / 30 = 1600, a whole number.
  const samplesPerFrame = track.sample_rate_hz / manifest.fps;
  const clips: AudioPlan['clips'] = [];
  const scenes = manifest.scenes.map((scene) => {
    const samples = scene.frame_count * samplesPerFrame;
    if (scene.audio === undefined) {
      return { samples, clipIndex: null };
    }
    const demuxer = demuxerForClip(scene.audio.path);
    if (demuxer === null) {
      // The voice check refuses such a file before a manifest exists, so this is a bug.
      throw new Error(`scene ${scene.id}'s audio is not a supported audio file: ${JSON.stringify(scene.audio.path)}`);
    }
    clips.push({ path: scene.audio.path, demuxer });
    return { samples, clipIndex: clips.length - 1 };
  });
  return { sampleRate: track.sample_rate_hz, channels: track.channels, bitrateKbps: track.bitrate_kbps, clips, scenes };
}

// '-protocol_whitelist file' keeps a clip from making FFmpeg open anything but local files.
export function clipInputArgs(audio: AudioPlan, clipPaths: string[]): string[] {
  if (clipPaths.length !== audio.clips.length) {
    throw new Error(`the plan has ${audio.clips.length} clips, but ${clipPaths.length} clip paths were given`);
  }
  return audio.clips.flatMap((clip, clipIndex) => ['-protocol_whitelist', 'file', '-f', clip.demuxer, '-i', `file:${clipPaths[clipIndex]}`]);
}

export function audioOutputArgs(audio: AudioPlan): string[] {
  return ['-map', '[audio]', '-c:a', AUDIO_ENCODER, '-b:a', `${audio.bitrateKbps}k`, '-ar', String(audio.sampleRate), '-ac', String(audio.channels)];
}

// Graph chains that end in the label [audio]. A stereo clip is mixed down to the mono track.
export function audioChains(audio: AudioPlan, pictureCount: number): string[] {
  const layout = audio.channels === 1 ? 'mono' : 'stereo';
  const chains = audio.scenes.map((scene, sceneIndex) => {
    const trim = `atrim=end_sample=${scene.samples}[a${sceneIndex}]`;
    if (scene.clipIndex === null) {
      return `anullsrc=r=${audio.sampleRate}:cl=${layout},${trim}`;
    }
    const input = `[${pictureCount + scene.clipIndex}:a:0]`;
    // Without rematrix_maxval=1 a stereo clip comes out 3 dB louder than a mono one, and a loud
    // one is cut off. The mix must happen in this same filter (ochl) for the limit to apply.
    const convert = `aresample=${audio.sampleRate}:ochl=${layout}:rematrix_maxval=1,aformat=sample_fmts=fltp:sample_rates=${audio.sampleRate}:channel_layouts=${layout}`;
    // asetpts restarts the clip's clock at 0: an MP3 or M4A file may not start there.
    return `${input}${convert},asetpts=N/SR/TB,apad=whole_len=${scene.samples},${trim}`;
  });
  const labels = audio.scenes.map((_, sceneIndex) => `[a${sceneIndex}]`).join('');
  return [...chains, `${labels}concat=n=${audio.scenes.length}:v=0:a=1[audio]`];
}

// Checked only for a video with audio, so a silent export needs no more of FFmpeg than before.
export const REQUIRED_AUDIO_FILTERS: readonly string[] = ['anullsrc', 'aresample', 'aformat', 'asetpts', 'apad', 'atrim'];
