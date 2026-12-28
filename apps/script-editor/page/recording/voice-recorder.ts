// The microphone, the camera and the browser's recorder. This is the one place that asks for a
// stream. Sound and picture come from one request and go into one recorder, so they have one clock.
//
// It decides nothing about takes; record-takes.ts does.
import { chooseFormat, VIDEO_BITS_PER_SECOND } from './recording-formats.ts';
import type { Format } from './recording-formats.ts';

export interface Recording extends Format {
  // The sound, and the picture too when it was recorded with a camera.
  content: Blob;
}

// A microphone or a camera.
export interface DeviceChoice {
  id: string;
  name: string;
}

// An empty id leaves the choice to the browser.
export interface WantedDevices {
  microphoneId: string;
  withCamera: boolean;
  cameraId: string;
}

export type Device = 'microphone' | 'camera';

export type OpenResult = { ok: true } | { ok: false; error: unknown };

export interface VoiceRecorder {
  // Turns off what is on, then asks the browser for these devices and turns them on: all of them, or
  // none. Null when `close` or another `open` came before the answer: then nothing is on.
  open(wanted: WantedDevices): Promise<OpenResult | null>;
  // Turns the microphone and the camera off, so that the browser no longer shows them as used.
  close(): void;
  // Of the devices that are on; the browser may have chosen others than those asked for. Empty
  // when there is none.
  microphoneId(): string;
  cameraId(): string;
  // What the camera sees, or null when no camera is on.
  picture(): MediaStream | null;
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

// The recorder hands over what it has once a second, so that a failure near the end costs little.
const PIECE_MS = 1_000;
// A recorder that never says that it has stopped must not keep the person waiting for ever.
const LONGEST_STOP_MS = 3_000;

function formatOfThisBrowser(withCamera: boolean): Format | null {
  if (typeof MediaRecorder === 'undefined') {
    return null;
  }
  return chooseFormat(withCamera, (type) => MediaRecorder.isTypeSupported(type));
}

export function browserCanRecord(withCamera: boolean): boolean {
  // Without a secure connection a browser has no mediaDevices, whatever the type says.
  const devices = navigator.mediaDevices as MediaDevices | undefined;
  return devices !== undefined && formatOfThisBrowser(withCamera) !== null;
}

// Browsers give the names only after they have allowed the device. Before that Chromium lists it without
// an id, and nobody can choose it.
export async function listDevices(): Promise<{ microphones: DeviceChoice[]; cameras: DeviceChoice[] }> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  function choicesOf(wantedKind: MediaDeviceKind, word: string): DeviceChoice[] {
    // 'communications' is a second name that Windows has for one of the others.
    const ofThisKind = devices.filter(({ kind, deviceId }) => kind === wantedKind && deviceId !== '' && deviceId !== 'communications');
    return ofThisKind.map(({ deviceId, label }, index) => ({ id: deviceId, name: label === '' ? `${word} ${index + 1}` : label }));
  }
  return { microphones: choicesOf('audioinput', 'Microphone'), cameras: choicesOf('videoinput', 'Camera') };
}

type AskBrowser = (constraints: MediaStreamConstraints) => Promise<MediaStream>;

interface OpenDevices {
  stream: MediaStream;
  microphone: MediaStreamTrack;
  camera: MediaStreamTrack | null;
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

// `insistOn`: the devices that must be the chosen ones.
function constraintsFor({ microphoneId, withCamera, cameraId }: WantedDevices, insistOn: Device[]): MediaStreamConstraints {
  // Echo cancellation and noise suppression are made for calls: they can dull a voice and swallow the
  // ends of words, and nothing plays here that could echo. The level control stays on, because a
  // narration that is too quiet is the likelier fault, and nobody here has to find the right level.
  const audio: MediaTrackConstraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: true };
  if (microphoneId !== '') {
    audio.deviceId = insistOn.includes('microphone') ? { exact: microphoneId } : { ideal: microphoneId };
  }
  // Wishes, not demands: with another size or pace the recording is as good as the camera is.
  const video: MediaTrackConstraints = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
  if (cameraId === '') {
    // Of the two cameras of a phone, the one beside the screen.
    video.facingMode = { ideal: 'user' };
  } else {
    video.deviceId = insistOn.includes('camera') ? { exact: cameraId } : { ideal: cameraId };
  }
  return withCamera ? { audio, video } : { audio };
}

// Not `instanceof Error`: in some browsers this error is none.
function isNotConnected(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'OverconstrainedError';
}

// Chromium may take another device than an 'ideal' one, although that is connected, so the chosen
// ones are insisted on. When one is not connected, the browser refuses and does not say which it was.
// Then the other choice alone is tried, and in the end the browser takes what there is.
const INSIST_ON: Device[][] = [['microphone', 'camera'], ['microphone'], ['camera']];

// `isStillWanted`: false once the person has closed the teleprompter or chosen something else. Another
// request would then light up a camera, or ask for permission, for nothing.
export async function askForDevices(wanted: WantedDevices, ask: AskBrowser, isStillWanted: () => boolean): Promise<MediaStream> {
  for (const insistOn of INSIST_ON) {
    try {
      return await ask(constraintsFor(wanted, insistOn));
    } catch (error) {
      if (!isNotConnected(error) || !isStillWanted()) {
        throw error;
      }
    }
  }
  return ask(constraintsFor(wanted, []));
}

function listenToLevel(stream: MediaStream): Pick<OpenDevices, 'context' | 'analyser'> {
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  // Not connected to the loudspeaker: the person would hear themselves.
  context.createMediaStreamSource(stream).connect(analyser);
  return { context, analyser };
}

function stopTracks(stream: MediaStream): void {
  stream.getTracks().forEach((track) => track.stop());
}

// `onLost`: a device was unplugged, its permission withdrawn, or the recorder has stopped by itself.
// It can come more than once.
export function makeVoiceRecorder(onLost: (lost: Device) => void): VoiceRecorder {
  let devices: OpenDevices | null = null;
  // Counts the calls of `open` and `close`, to tell an answer that comes too late.
  let latestCall = 0;
  let running: RunningRecorder | null = null;
  const samples = new Float32Array(2_048);

  function close(): void {
    latestCall += 1;
    if (devices !== null) {
      stopTracks(devices.stream);
      void devices.context.close();
      devices = null;
    }
  }

  function tellLost(): void {
    const isCameraLost = devices?.camera?.readyState === 'ended' && devices.microphone.readyState !== 'ended';
    onLost(isCameraLost ? 'camera' : 'microphone');
  }

  async function open(wanted: WantedDevices): Promise<OpenResult | null> {
    close();
    const thisCall = latestCall;
    try {
      const stream = await askForDevices(
        wanted,
        (constraints) => navigator.mediaDevices.getUserMedia(constraints),
        () => thisCall === latestCall,
      );
      const [microphone] = stream.getAudioTracks();
      const [camera = null] = stream.getVideoTracks();
      if (thisCall !== latestCall || microphone === undefined) {
        stopTracks(stream);
        return null;
      }
      stream.getTracks().forEach((track) => track.addEventListener('ended', tellLost));
      try {
        devices = { stream, microphone, camera, ...listenToLevel(stream) };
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
    if (devices === null) {
      return 0;
    }
    if (devices.stream.getTracks().some((track) => track.readyState === 'ended')) {
      tellLost();
      return 0;
    }
    devices.analyser.getFloatTimeDomainData(samples);
    return samples.reduce((highest, sample) => Math.max(highest, Math.abs(sample)), 0);
  }

  function start(): void {
    const format = formatOfThisBrowser(devices !== null && devices.camera !== null);
    if (devices === null || format === null) {
      throw new Error('there is no microphone or no format');
    }
    const recorder = new MediaRecorder(devices.stream, { mimeType: format.type, audioBitsPerSecond: 128_000, videoBitsPerSecond: VIDEO_BITS_PER_SECOND });
    const started: RunningRecorder = { recorder, format, pieces: [], isAskedToStop: false, whenStopped: Promise.resolve() };
    recorder.addEventListener('dataavailable', ({ data }) => void started.pieces.push(data));
    started.whenStopped = new Promise((resolve) => {
      // This event comes after the last piece, also when an error or a lost microphone ends it.
      recorder.addEventListener('stop', () => {
        resolve();
        if (!started.isAskedToStop) {
          tellLost();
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
    return { recording: { content: new Blob(pieces, { type: format.type }), ...format }, isWhole };
  }

  return {
    open,
    close,
    microphoneId: () => devices?.microphone.getSettings().deviceId ?? '',
    cameraId: () => devices?.camera?.getSettings().deviceId ?? '',
    picture: () => (devices === null || devices.camera === null ? null : devices.stream),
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
