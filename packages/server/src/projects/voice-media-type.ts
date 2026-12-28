// Recognises a file of a voice track from its first bytes. The type is stored for good and a
// later web server will repeat it, so it is never taken from the file's name. The sounds are the
// ones a video can be made from (CLIP_EXTENSIONS); the JSON is the file with the word times.

// Enough to look past the zeros that some programs write before an MP3.
export const VOICE_FIRST_BYTES = 65_536;

const WAV_STARTS = ['RIFF', 'RIFX', 'RF64', 'BW64'];
const AIFF_KINDS = ['AIFF', 'AIFC'];
// The names a first box of an MP4 or QuickTime file can have.
const MP4_BOXES = ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'];

export type VoiceMediaType = 'audio/wav' | 'audio/aiff' | 'audio/mp4' | 'audio/mpeg' | 'application/json';

const SOUND_MEDIA_TYPES: readonly string[] = ['audio/wav', 'audio/aiff', 'audio/mp4', 'audio/mpeg'] satisfies VoiceMediaType[];
// A browser downloads such a file and does not run it.
export const UNKNOWN_MEDIA_TYPE = 'application/octet-stream';

// FFmpeg can use sound that is not recognised here, such as an MP3 with other bytes before its
// first frame. So a sound file of an unknown kind is kept too, as a picture of a deck is.
export function withSoundType<File extends { mediaType: string }>(file: File): File {
  return SOUND_MEDIA_TYPES.includes(file.mediaType) ? file : { ...file, mediaType: UNKNOWN_MEDIA_TYPE };
}

// `firstBytes` is the start of the file, up to VOICE_FIRST_BYTES, and `sizeBytes` the size of the
// whole file. Null for any other kind of file.
export function voiceMediaType(firstBytes: Uint8Array, sizeBytes: number): VoiceMediaType | null {
  // One character for each byte.
  const text = Buffer.from(firstBytes).toString('latin1');
  const start = text.slice(0, 4);
  const kind = text.slice(8, 12);
  if (WAV_STARTS.includes(start) && kind === 'WAVE') {
    return 'audio/wav';
  }
  if (start === 'FORM' && AIFF_KINDS.includes(kind)) {
    return 'audio/aiff';
  }
  if (MP4_BOXES.includes(text.slice(4, 8)) && firstBoxFits(firstBytes, sizeBytes)) {
    return 'audio/mp4';
  }
  if (startsLikeMp3(firstBytes)) {
    return 'audio/mpeg';
  }
  return /^[ \t\r\n]*\{/.test(text) ? 'application/json' : null;
}

// A box begins with its size. In a text such as "Our free offer" those bytes are letters, and
// letters make a size of more than 500 MB.
function firstBoxFits(firstBytes: Uint8Array, sizeBytes: number): boolean {
  const bytes = Buffer.from(firstBytes);
  const shortSize = bytes.readUInt32BE(0);
  if (shortSize === 0) {
    return true; // The box goes on to the end of the file.
  }
  if (shortSize === 1) {
    // The real size follows the name, in eight bytes.
    return bytes.length >= 16 && bytes.readBigUInt64BE(8) >= 16n && bytes.readBigUInt64BE(8) <= BigInt(sizeBytes);
  }
  return shortSize >= 8 && shortSize <= sizeBytes;
}

// An MP3 begins with an ID3 tag or with its first frame.
function startsLikeMp3(bytes: Uint8Array): boolean {
  const firstUsed = bytes.findIndex((byte) => byte !== 0);
  if (firstUsed === -1) {
    return false;
  }
  const start = bytes.subarray(firstUsed, firstUsed + 3);
  if (Buffer.from(start).toString('latin1') === 'ID3') {
    return true;
  }
  const [first, second = 0, third = 0xff] = start;
  const isFrameStart = first === 0xff && (second & 0xe0) === 0xe0;
  // Layer III, which an MP3 is, or II. Raw AAC starts in the same way with zeros here, and a text
  // in UTF-16 with the value of layer I, which nobody uses.
  const isMpegLayer = [0x02, 0x04].includes(second & 0x06);
  // Values that no frame has.
  const hasUsableRates = (third & 0xf0) !== 0xf0 && (third & 0x0c) !== 0x0c;
  return isFrameStart && isMpegLayer && hasUsableRates;
}
