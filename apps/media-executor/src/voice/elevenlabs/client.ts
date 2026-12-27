// Sends one narration to ElevenLabs and reads its reply. One call is one HTTP request, never
// repeated here: the service describes no way to recognize a repeated request, so a second try
// after a lost reply could be paid for twice.
//
// Written from elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps, read
// 2026-12-26. No real reply has been seen yet.
import { z } from 'zod';
import type { CharacterTiming } from '../word-timing.ts';

const SERVICE_URL = 'https://api.elevenlabs.io/v1/text-to-speech';
export const OUTPUT_FORMAT = 'mp3_44100_128';
export const REQUEST_TIMEOUT_MS = 120_000;
// Two minutes of this sound is 2.6 MB in base64, and its character times are under 1 MB.
const MAX_REPLY_BYTES = 16_000_000;

export interface SpeechRequest {
  voice: string;
  model: string;
  text: string;
}

// `mayBeBilled` is false only when the service said no before making any sound.
type SpeechAnswer =
  | { status: 'received'; audio: Buffer; timing: CharacterTiming | null }
  | { status: 'failed'; mayBeBilled: boolean; reason: string };

// `reportedCharacterCost` is what the service says the request cost, or null when it said nothing
// that can be used. Its documentation does not name the unit, so it is not turned into dollars.
export type SpeechResult = SpeechAnswer & { reportedCharacterCost: number | null };

export interface SpeechClientOptions {
  apiKey: string;
  fetch: typeof fetch;
  timeoutMs?: number;
}

// Sends one request; `abandon` gives up waiting for the reply.
export type SendSpeech = (request: SpeechRequest, abandon?: AbortSignal) => Promise<SpeechResult>;

const TimingSchema = z.object({
  characters: z.array(z.string()),
  character_start_times_seconds: z.array(z.number()),
  character_end_times_seconds: z.array(z.number()),
});
// The times are checked apart: sound without usable times is still worth keeping.
const ReplySchema = z.object({ audio_base64: z.string().min(1), alignment: z.unknown().optional() });

function failed(mayBeBilled: boolean, reason: string): SpeechAnswer {
  return { status: 'failed', mayBeBilled, reason };
}

// Everything that decides what is sent. The preview's digest covers this same value.
export function speechHttpRequest(request: SpeechRequest): { url: string; body: string } {
  const url = `${SERVICE_URL}/${encodeURIComponent(request.voice)}/with-timestamps?output_format=${OUTPUT_FORMAT}`;
  return { url, body: JSON.stringify({ text: request.text, model_id: request.model }) };
}

// The service said no to the request itself. 408 is different: it stopped waiting halfway, and
// what it had done by then is not known.
function wasRefusedBeforeSpeaking(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408;
}

// The body of a refusal is not shown: it is text from the network, and could repeat the request.
function refusalReason(status: number): string {
  const meanings: Record<number, string> = {
    401: 'the key was not accepted, or may not be used for this',
    402: 'the account must be paid up or upgraded first',
    403: 'the key may not be used for this',
    404: 'there is no such voice',
    408: 'the service stopped waiting for the request',
    422: 'the voice, the model or the text was not accepted',
    429: 'too many requests, or no credits left',
  };
  const meaning = meanings[status];
  return `ElevenLabs answered HTTP ${status}${meaning === undefined ? '' : ` (${meaning})`}`;
}

// From elevenlabs.io/docs/api-reference/introduction, read 2026-12-27.
const COST_HEADER = 'character-cost';
// Digits only: no sign, exponent, space or second value.
const PLAIN_NUMBER = /^\d{1,9}(\.\d{1,6})?$/;

function readReportedCost(headers: Headers): number | null {
  const text = headers.get(COST_HEADER) ?? '';
  return PLAIN_NUMBER.test(text) ? Number(text) : null;
}

// The reply's text, or null when it is larger than allowed; reading stops there.
async function readBounded(response: Response): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let byteCount = 0;
  if (response.body !== null) {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      byteCount += chunk.byteLength;
      if (byteCount > MAX_REPLY_BYTES) {
        return null;
      }
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

// Null when it is not base64. Buffer.from skips characters it does not know, so the result is
// written back and compared.
function decodeBase64(text: string): Buffer | null {
  const bytes = Buffer.from(text, 'base64');
  return bytes.toString('base64') === text ? bytes : null;
}

// An MP3 starts with an ID3 tag or with the eleven set bits of a sound frame.
function looksLikeMp3(bytes: Buffer): boolean {
  const hasTag = bytes.subarray(0, 3).toString('latin1') === 'ID3';
  const hasFrame = bytes.length >= 2 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0;
  return hasTag || hasFrame;
}

function readReply(text: string): SpeechAnswer {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return failed(true, 'the reply was not valid JSON');
  }
  const reply = ReplySchema.safeParse(raw);
  if (!reply.success) {
    return failed(true, 'the reply had no audio');
  }
  const audio = decodeBase64(reply.data.audio_base64);
  if (audio === null || !looksLikeMp3(audio)) {
    return failed(true, 'the audio in the reply could not be read');
  }
  const timing = TimingSchema.safeParse(reply.data.alignment);
  if (!timing.success) {
    return { status: 'received', audio, timing: null };
  }
  const { characters, character_start_times_seconds: startSeconds, character_end_times_seconds: endSeconds } = timing.data;
  return { status: 'received', audio, timing: { characters, startSeconds, endSeconds } };
}

export function createSpeechClient(options: SpeechClientOptions): SendSpeech {
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;

  return async (request, abandon) => {
    const { url, body } = speechHttpRequest(request);
    // The limit covers reading the reply as well as waiting for it.
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    const signal = abandon === undefined ? timeout.signal : AbortSignal.any([timeout.signal, abandon]);
    // Kept also when the rest of the reply never arrives.
    let reportedCharacterCost: number | null = null;
    const ended = (answer: SpeechAnswer): SpeechResult => ({ ...answer, reportedCharacterCost });
    try {
      const response = await options.fetch(url, {
        method: 'POST',
        headers: { 'xi-api-key': options.apiKey, 'content-type': 'application/json' },
        body,
        // A redirect could carry the key to another host, so it is never followed.
        redirect: 'manual',
        signal,
      });
      reportedCharacterCost = readReportedCost(response.headers);
      if (response.status !== 200) {
        // The rest of the reply is not wanted; closing it frees the connection.
        await response.body?.cancel();
        return ended(failed(!wasRefusedBeforeSpeaking(response.status), refusalReason(response.status)));
      }
      const text = await readBounded(response);
      return ended(text === null ? failed(true, 'the reply was too large') : readReply(text));
    } catch {
      // The error's own text is not shown: Node repeats a header it cannot send, key included.
      if (abandon?.aborted === true) {
        return ended(failed(true, 'the run was interrupted before the reply arrived'));
      }
      if (timeout.signal.aborted) {
        return ended(failed(true, `no reply arrived within ${timeoutMs / 1000} seconds`));
      }
      return ended(failed(true, 'the connection failed or broke off'));
    } finally {
      clearTimeout(timer);
    }
  };
}
