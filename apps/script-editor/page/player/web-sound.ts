// The player's sound, by Web Audio. Its clock runs evenly while a tab is hidden or the page is busy.
import type { Sound } from './playback-parts.ts';

// The rate of the video's sound track. A clip is changed to it when it is decoded.
const SAMPLE_RATE = 48_000;

// Rejects for a format this browser does not know, such as AIFF in Chrome. An offline context
// decodes without a press of the person, which a context that plays has to wait for.
export function decodeClip(bytes: ArrayBuffer): Promise<AudioBuffer> {
  return new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(bytes);
}

// `render` mixes every clip to one channel. Asked for exactly one, Web Audio makes a stereo sound
// the mean of its two sides, as FFmpeg does there; both loudspeakers then get the same.
function makeMonoOutput(context: AudioContext): GainNode {
  const mono = context.createGain();
  mono.channelCount = 1;
  mono.channelCountMode = 'explicit';
  mono.channelInterpretation = 'speakers';
  mono.connect(context.destination);
  return mono;
}

export function makeWebSound(): Sound<AudioBuffer> {
  // Made at the first Play: a browser lets no sound out before the person has pressed something.
  let output: { context: AudioContext; mono: GainNode } | null = null;
  const started = new Set<AudioBufferSourceNode>();

  // Browsers do these in the order they were asked for. One that fails leaves the clock standing.
  const setRunning = (isRunning: boolean) => {
    const change = isRunning ? output?.context.resume() : output?.context.suspend();
    change?.catch((error: unknown) => console.error(error));
  };

  const time = () => output?.context.currentTime ?? 0;

  return {
    wake: () => {
      if (output === null) {
        const context = new AudioContext();
        output = { context, mono: makeMonoOutput(context) };
      }
      setRunning(true);
    },
    rest: () => setRunning(false),
    time,
    // Some browsers do not say how late the loudspeaker is.
    heardTime: () => time() - (output?.context.outputLatency || 0),
    start: (clip, at, part) => {
      if (output === null) {
        return;
      }
      const source = output.context.createBufferSource();
      source.buffer = clip;
      source.connect(output.mono);
      source.addEventListener('ended', () => started.delete(source));
      source.start(at, part.offset, part.duration);
      started.add(source);
    },
    stopAll: () => {
      for (const source of started) {
        source.stop();
        // At once, also while the clock is standing.
        source.disconnect();
      }
      started.clear();
    },
  };
}
