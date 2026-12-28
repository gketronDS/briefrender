// What the browser is asked to record, and how large a recording may be. No browser objects.
export interface Format {
  // As it is sent to the server, such as 'audio/webm;codecs=opus'.
  type: string;
  // For the name of a downloaded file.
  extension: string;
  hasPicture: boolean;
}

// The first one that the browser can record is taken. The server knows all of them.
const SOUND_FORMATS: Format[] = [
  { type: 'audio/webm;codecs=opus', extension: 'webm', hasPicture: false },
  { type: 'audio/mp4', extension: 'm4a', hasPicture: false },
  { type: 'audio/ogg;codecs=opus', extension: 'ogg', hasPicture: false },
];
// WebM first: Chrome, Edge and Firefox all write it, and what there is of it can be read when its end
// is missing. VP8 is the lightest of its codecs, so a slow computer drops fewer pictures. Then MP4
// with H.264, for a Safari that writes no WebM. The last two leave the codecs to the browser.
const CAMERA_FORMATS: Format[] = [
  { type: 'video/webm;codecs=vp8,opus', extension: 'webm', hasPicture: true },
  { type: 'video/mp4;codecs=avc1.42E01F,mp4a.40.2', extension: 'mp4', hasPicture: true },
  { type: 'video/webm', extension: 'webm', hasPicture: true },
  { type: 'video/mp4', extension: 'mp4', hasPicture: true },
];

// Enough for a face in 1280x720. The longest take is then about 40 MB.
export const VIDEO_BITS_PER_SECOND = 2_500_000;

// What the server takes at most (MAX_CLIP_BYTES and MAX_CAMERA_UPLOAD_BYTES there; a test compares).
// A browser may record with more bits than it was asked for.
export const LARGEST_RECORDING_BYTES = { sound: 100_000_000, picture: 300_000_000 };

// Null when the browser can record none of them.
export function chooseFormat(withCamera: boolean, isSupported: (type: string) => boolean): Format | null {
  const formats = withCamera ? CAMERA_FORMATS : SOUND_FORMATS;
  return formats.find(({ type }) => isSupported(type)) ?? null;
}

// Null when the server takes a recording of this size.
export function whyTooLarge(bytes: number, hasPicture: boolean): string | null {
  const largest = hasPicture ? LARGEST_RECORDING_BYTES.picture : LARGEST_RECORDING_BYTES.sound;
  if (bytes <= largest) {
    return null;
  }
  return `The recording is larger than the ${largest / 1_000_000} MB that the editor takes, so it was not sent. Download it if you want to keep it, and record the scene again in a shorter take.`;
}
