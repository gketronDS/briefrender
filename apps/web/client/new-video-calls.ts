// Every request of the page "New video". A request never throws: whatever goes wrong comes back as
// a refusal with sentences to show.
import type { Refusal } from '../../script-editor/script-types.ts';
import { NEW_VIDEO_HEADER } from '../server/new-video-types.ts';
import type { NewVideoReply, NewVideoWords } from '../server/new-video-types.ts';

const ADDRESS = '/api/new-video';
// What the server wrote into the page. It goes back with a file; see request-guard.ts.
const token = document.querySelector<HTMLMetaElement>('meta[name="script-token"]')?.content ?? '';

async function ask<Reply>(options: RequestInit): Promise<Reply | Refusal> {
  try {
    const response = await fetch(ADDRESS, options);
    return (await response.json()) as Reply | Refusal;
  } catch {
    return { ok: false, reason: 'no_answer', messages: ['The app does not answer. Was it ended in the terminal?'] };
  }
}

export function readNewVideo(): Promise<NewVideoReply> {
  return ask<Extract<NewVideoReply, { ok: true }>>({});
}

// `bytes` is null for the sample.
export function sendNewVideo(words: NewVideoWords, bytes: ArrayBuffer | null): Promise<{ ok: true } | Refusal> {
  const headers = {
    'content-type': 'application/octet-stream',
    'x-script-token': token,
    [NEW_VIDEO_HEADER]: encodeURIComponent(JSON.stringify(words)),
  };
  return ask<{ ok: true }>({ method: 'POST', headers, body: bytes });
}
