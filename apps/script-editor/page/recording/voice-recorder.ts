// The microphone and the browser's recorder. This is the one place that asks for a stream and
// chooses the format of a recording.
//
// It decides nothing about takes; record-takes.ts does.

export interface Recording {
  sound: Blob;
  // As it is sent to the server, such as 'audio/webm;codecs=opus'.
  type: string;
  // For the name of a downloaded file.
  extension: string;
}

export interface MicrophoneChoice {
  id: string;
  name: string;
}

export type OpenResult = { ok: true } | { ok: false; error: unknown };

export interface VoiceRecorder {
  // Asks the browser for the microphone and turns it on. Null when `close` or another `open` came
  // before the answer: then nothing is on.
  open(microphoneId: string): Promise<OpenResult | null>;
  // Turns the microphone off, so that the browser no longer shows it as used.
  close(): void;
  // Of the microphone that is on; the browser may have chosen another than the one asked for.
  microphoneId(): string;
  // From 0 to 1: the highest point of the sound wave just now.
  level(): number;
  // Throws when the browser cannot record.
  start(): void;
  pause(): void;
  resume(): void;
  // Ends a recording that nobody wants.
  discard(): void;
  // Goes on for `tailMs`, unless it is paused, and then stops.
  // Also after the recorder has ended by itself: whatever was recorded until then. `isWhole` is false
  // when the browser never said that it was finished: the last second may then be missing.
  stop(tailMs: number): Promise<{ recording: Recording; isWhole: boolean }>;
}

// The first one that the browser can record is taken. The server knows all three.
type Format = Omit<Recording, 'sound'>;
const FORMATS: Format[] = [
  { type: 'audio/webm;codecs=opus', extension: 'webm' },
  { type: 'audio/mp4', extension: 'm4a' },
  { type: 'audio/ogg;codecs=opus', extension: 'ogg' },
];
// The recorder hands over what it has once a second, so that a failure near the end costs little.
const PIECE_MS = 1_000;
// A recorder that never says that it has stopped must not keep the person waiting for ever.
const LONGEST_STOP_MS = 3_000;

function chooseFormat(): Format | null {
  if (typeof MediaRecorder === 'undefined') {
    return null;
  }
  return FORMATS.find(({ type }) => MediaRecorder.isTypeSupported(type)) ?? null;
}

export function browserCanRecord(): boolean {
  // Without a secure connection a browser has no mediaDevices, whatever the type says.
  const devices = navigator.mediaDevices as MediaDevices | undefined;
  return devices !== undefined && chooseFormat() !== null;
}

// Browsers give the names only after they have allowed the microphone.
export async function listMicrophones(): Promise<MicrophoneChoice[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  // 'communications' is a second name that Windows has for one of the others.
  const microphones = devices.filter(({ kind, deviceId }) => kind === 'audioinput' && deviceId !== 'communications');
  return microphones.map(({ deviceId, label }, index) => ({ id: deviceId, name: label === '' ? `Microphone ${index + 1}` : label }));
}

interface OpenMicrophone {
  stream: MediaStream;
  track: MediaStreamTrack;
  context: AudioContext;
  analyser: AnalyserNode;
}

interface RunningRecorder {
  recorder: MediaRecorder;
  format: Format;
  pieces: Blob[];
  isAskedToStop: boolean;
  whenStopped: Promise<void>;
}

type AskBrowser = (constraints: MediaStreamConstraints) => Promise<MediaStream>;

function constraintsFor(microphoneId: string, mustBeChosen: boolean): MediaStreamConstraints {
  // Echo cancellation and noise suppression are made for calls: they can dull a voice and swallow the
  // ends of words, and nothing plays here that could echo. The level control stays on, because a
  // narration that is too quiet is the likelier fault, and nobody here has to find the right level.
  const audio: MediaTrackConstraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: true };
  if (microphoneId !== '') {
    audio.deviceId = mustBeChosen ? { exact: microphoneId } : { ideal: microphoneId };
  }
  return { audio };
}

// Not `instanceof Error`: in some browsers this error is none.
function isNotConnected(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'OverconstrainedError';
}

// Chromium may take another microphone than an 'ideal' one, although that is connected, so the chosen
// one is insisted on. When it is not connected, the browser takes what there is, unless the person has
// closed the recorder meanwhile: then no other microphone may be turned on.
export async function askForMicrophone(microphoneId: string, ask: AskBrowser, isStillWanted: () => boolean): Promise<MediaStream> {
  try {
    return await ask(constraintsFor(microphoneId, true));
  } catch (error) {
    if (!isNotConnected(error) || !isStillWanted()) {
      throw error;
    }
    return ask(constraintsFor(microphoneId, false));
  }
}

function listenToLevel(stream: MediaStream): Pick<OpenMicrophone, 'context' | 'analyser'> {
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  // Not connected to the loudspeaker: the person would hear themselves.
  context.createMediaStreamSource(stream).connect(analyser);
  return { context, analyser };
}

function stopTracks(stream: MediaStream): void {
  stream.getTracks().forEach((track) => track.stop());
}

// `onLost`: the microphone was unplugged, its permission withdrawn, or the recorder has stopped by
// itself. It can come more than once.
export function makeVoiceRecorder(onLost: () => void): VoiceRecorder {
  let microphone: OpenMicrophone | null = null;
  // Counts the calls of `open` and `close`, to tell an answer that comes too late.
  let latestCall = 0;
  let running: RunningRecorder | null = null;
  const samples = new Float32Array(2_048);

  function close(): void {
    latestCall += 1;
    if (microphone !== null) {
      stopTracks(microphone.stream);
      void microphone.context.close();
      microphone = null;
    }
  }

  async function open(microphoneId: string): Promise<OpenResult | null> {
    close();
    const thisCall = latestCall;
    try {
      const ask: AskBrowser = (constraints) => navigator.mediaDevices.getUserMedia(constraints);
      const stream = await askForMicrophone(microphoneId, ask, () => thisCall === latestCall);
      const [track] = stream.getAudioTracks();
      if (thisCall !== latestCall || track === undefined) {
        stopTracks(stream);
        return null;
      }
      track.addEventListener('ended', onLost);
      try {
        microphone = { stream, track, ...listenToLevel(stream) };
      } catch (error) {
        stopTracks(stream);
        throw error;
      }
      return { ok: true };
    } catch (error) {
      return thisCall === latestCall ? { ok: false, error } : null;
    }
  }

  function level(): number {
    if (microphone === null) {
      return 0;
    }
    if (microphone.track.readyState === 'ended') {
      onLost();
      return 0;
    }
    microphone.analyser.getFloatTimeDomainData(samples);
    return samples.reduce((highest, sample) => Math.max(highest, Math.abs(sample)), 0);
  }

  function start(): void {
    const format = chooseFormat();
    if (microphone === null || format === null) {
      throw new Error('there is no microphone or no format');
    }
    const recorder = new MediaRecorder(microphone.stream, { mimeType: format.type, audioBitsPerSecond: 128_000 });
    const started: RunningRecorder = { recorder, format, pieces: [], isAskedToStop: false, whenStopped: Promise.resolve() };
    recorder.addEventListener('dataavailable', ({ data }) => void started.pieces.push(data));
    started.whenStopped = new Promise((resolve) => {
      // This event comes after the last piece, also when an error or a lost microphone ends it.
      recorder.addEventListener('stop', () => {
        resolve();
        if (!started.isAskedToStop) {
          onLost();
        }
      });
    });
    recorder.start(PIECE_MS);
    running = started;
  }

  function discard(): void {
    if (running === null) {
      return;
    }
    running.isAskedToStop = true;
    if (running.recorder.state !== 'inactive') {
      running.recorder.stop();
    }
    running = null;
  }

  async function stop(tailMs: number): Promise<{ recording: Recording; isWhole: boolean }> {
    if (running === null) {
      throw new Error('nothing was recorded');
    }
    const { recorder, format, pieces, whenStopped } = running;
    running.isAskedToStop = true;
    if (recorder.state === 'recording') {
      await new Promise((resolve) => setTimeout(resolve, tailMs));
    }
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    const tooLate = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), LONGEST_STOP_MS));
    const isWhole = await Promise.race([whenStopped.then(() => true), tooLate]);
    return { recording: { sound: new Blob(pieces, { type: format.type }), ...format }, isWhole };
  }

  return {
    open,
    close,
    microphoneId: () => microphone?.track.getSettings().deviceId ?? '',
    level,
    start,
    pause: () => {
      if (running?.recorder.state === 'recording') {
        running.recorder.pause();
      }
    },
    resume: () => {
      if (running?.recorder.state === 'paused') {
        running.recorder.resume();
      }
    },
    discard,
    stop,
  };
}
