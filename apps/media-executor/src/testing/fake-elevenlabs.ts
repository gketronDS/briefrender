// A stand-in for the ElevenLabs service: a fetch that does no I/O, records what it was asked,
// and answers with a real MP3 and even character times. The shape of the reply follows the
// documentation; it was not recorded from the service.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTestFfmpeg } from './audio.ts';

export const FAKE_KEY = 'test-key-not-real';

// A tone of this many seconds.
export async function toneMp3(seconds: number): Promise<Buffer> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-fake-elevenlabs-'));
  try {
    const path = join(folder, 'tone.mp3');
    await runTestFfmpeg(['-f', 'lavfi', '-i', `sine=440:r=44100:d=${seconds}`, '-b:a', '128k', `file:${path}`]);
    return await readFile(path);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export interface RecordedRequest {
  url: string;
  init: RequestInit;
  text: string;
}

export interface FakeElevenLabs {
  fetch: typeof fetch;
  requests: RecordedRequest[];
}

// The reply for `text`, its characters spread evenly over `seconds`.
export function speechReply(text: string, mp3: Buffer, seconds: number) {
  const characters = [...text];
  const step = seconds / characters.length;
  return {
    audio_base64: mp3.toString('base64'),
    alignment: {
      characters,
      character_start_times_seconds: characters.map((_, index) => index * step),
      character_end_times_seconds: characters.map((_, index) => (index + 1) * step),
    },
    normalized_alignment: null,
  };
}

// `answer` decides each reply; the request's place in the run counts from 0.
export function fakeElevenLabs(answer: (request: RecordedRequest, index: number) => Response | Promise<Response>): FakeElevenLabs {
  const requests: RecordedRequest[] = [];
  const fakeFetch = async (url: unknown, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { text: string };
    const request = { url: String(url), init: init ?? {}, text: body.text };
    requests.push(request);
    return answer(request, requests.length - 1);
  };
  return { fetch: fakeFetch as typeof fetch, requests };
}

// Never answers, and fails like the real fetch when the caller gives up.
export function neverAnswers(request: RecordedRequest): Promise<Response> {
  return new Promise((_, reject) => {
    const signal = request.init.signal;
    signal?.addEventListener('abort', () => reject(signal.reason));
  });
}
