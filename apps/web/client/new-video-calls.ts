// Every request of the page "New video". A request never throws: whatever goes wrong comes back as
// a refusal with sentences to show.
import type { Refusal } from '../../script-editor/script-types.ts';
import { NEW_VIDEO_HEADER } from '../server/new-video-types.ts';
import type { LinkReply, NewVideoReply, NewVideoWords } from '../server/new-video-types.ts';

const ADDRESS = '/api/new-video';
// What the server wrote into the page. It goes back with every request that asks for work; see request-guard.ts.
const token = document.querySelector<HTMLMetaElement>('meta[name="script-token"]')?.content ?? '';

async function ask<Reply>(options: RequestInit, address = ADDRESS): Promise<Reply | Refusal> {
  try {
    const response = await fetch(address, options);
    return (await response.json()) as Reply | Refusal;
  } catch {
    return { ok: false, reason: 'no_answer', messages: ['The app does not answer. Was it ended in the terminal?'] };
  }
}

export function readNewVideo(): Promise<NewVideoReply> {
  return ask<Extract<NewVideoReply, { ok: true }>>({});
}

// What a link leads to, from its text alone.
export function askAboutLink(link: string): Promise<LinkReply> {
  const headers = { 'content-type': 'application/json', 'x-script-token': token };
  return ask<Extract<LinkReply, { ok: true }>>({ method: 'POST', headers, body: JSON.stringify({ link }) }, `${ADDRESS}/link`);
}

export function forgetChoice(): Promise<{ ok: true } | Refusal> {
  const headers = { 'content-type': 'application/json', 'x-script-token': token };
  return ask<{ ok: true }>({ method: 'POST', headers, body: '{}' }, `${ADDRESS}/forget-choice`);
}

// `bytes` is null for a link and for the sample.
export function sendNewVideo(words: NewVideoWords, bytes: ArrayBuffer | null): Promise<{ ok: true } | Refusal> {
  const headers = {
    'content-type': 'application/octet-stream',
    'x-script-token': token,
    [NEW_VIDEO_HEADER]: encodeURIComponent(JSON.stringify(words)),
  };
  return ask<{ ok: true }>({ method: 'POST', headers, body: bytes });
}
