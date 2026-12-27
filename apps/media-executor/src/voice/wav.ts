// The header of an uncompressed 16-bit mono WAV file, and a silent file built from it.
export const WAV_HEADER_BYTES = 44;
const BYTES_PER_SAMPLE = 2;

export function wavHeader(sampleCount: number, sampleRate: number): Buffer {
  const dataBytes = sampleCount * BYTES_PER_SAMPLE;
  const header = Buffer.alloc(WAV_HEADER_BYTES);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(WAV_HEADER_BYTES - 8 + dataBytes, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  // The size of the format block, then: 1 = uncompressed, 1 channel.
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * BYTES_PER_SAMPLE, 28);
  header.writeUInt16LE(BYTES_PER_SAMPLE, 32);
  header.writeUInt16LE(BYTES_PER_SAMPLE * 8, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

// The reference's sample rate for silence.
const SILENCE_SAMPLE_RATE = 44_100;

// The caller bounds `seconds`: the whole file is built in memory (88 KB a second).
export function silentWav(seconds: number): Buffer {
  // As the reference: whole samples, rounded down, and at least one.
  const sampleCount = Math.max(1, Math.floor(SILENCE_SAMPLE_RATE * seconds));
  const silence = Buffer.alloc(sampleCount * BYTES_PER_SAMPLE);
  return Buffer.concat([wavHeader(sampleCount, SILENCE_SAMPLE_RATE), silence]);
}
