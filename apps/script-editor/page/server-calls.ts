// Every request the page makes. A request never throws: whatever goes wrong comes back as a
// refusal with sentences to show.
import type { CheckRequest, FreeVoiceRequest, PlayerReply, Refusal, SaveRequest, StartReply, TakeChoiceRequest, TakeClearRequest, TakeSavedReply, ViewReply, VoicePreviewReply, VoicePreviewRequest, VoiceRunView, VoiceSendRequest } from '../script-types.ts';

let token = document.querySelector<HTMLMetaElement>('meta[name="script-token"]')?.content ?? '';

function noAnswer(message: string): Refusal {
  return { ok: false, reason: 'no_answer', messages: [message] };
}

const NO_ANSWER = 'The editor does not answer. Was it ended in the terminal? Your text is still on this page: copy it before you close or reload.';
const NO_ANSWER_TO_TAKE = 'The editor does not answer. Was it ended in the terminal? Start it there again with the same port, then press “Try again”. Until then the recording is only on this page.';

async function ask<Reply>(path: string, options: RequestInit, sentence = NO_ANSWER): Promise<Reply | Refusal> {
  let response: Response;
  try {
    response = await fetch(path, options);
  } catch {
    return noAnswer(sentence);
  }
  try {
    return (await response.json()) as Reply | Refusal;
  } catch {
    return noAnswer(`The editor gave an answer this page cannot read (status ${response.status}).`);
  }
}

function change<Reply>(path: string, body: unknown): Promise<Reply | Refusal> {
  const headers = { 'content-type': 'application/json', 'x-script-token': token };
  return ask<Reply>(path, { method: 'POST', headers, body: JSON.stringify(body) });
}

export const readScript = () => ask<ViewReply>('/api/script', {});
export const readPlayer = () => ask<PlayerReply>('/api/player', {});
export const readVoiceRun = () => ask<VoiceRunView>('/api/voice/run', {});
export const saveScenes = (save: SaveRequest) => change<ViewReply>('/api/save', save);
export const checkScenes = (check: CheckRequest) => change<ViewReply>('/api/check', check);
export const previewVoice = (preview: VoicePreviewRequest) => change<VoicePreviewReply>('/api/voice/preview', preview);
export const sendVoice = (send: VoiceSendRequest) => change<StartReply>('/api/voice/send', send);
export const makeFreeVoice = (request: FreeVoiceRequest) => change<StartReply>('/api/voice/free', request);
export const useTake = (choice: TakeChoiceRequest) => change<ViewReply>('/api/take/use', choice);
export const clearTake = (clear: TakeClearRequest) => change<ViewReply>('/api/take/clear', clear);

// A recording, and what was read in it.
export interface TakeUpload {
  sound: Blob;
  type: string;
  sceneId: string;
  wordsSha256: string;
  fingerprint: string;
}

export function sendTake({ sound, type, sceneId, wordsSha256, fingerprint }: TakeUpload): Promise<TakeSavedReply> {
  const headers = { 'content-type': type, 'x-script-token': token, 'x-take-scene': sceneId, 'x-take-words': wordsSha256, 'x-take-plan': fingerprint };
  return ask<TakeSavedReply>('/api/take', { method: 'POST', headers, body: sound }, NO_ANSWER_TO_TAKE);
}

// An editor that was ended and started again has a new token. A reload of the page would fetch it
// too, but would lose a recording that is not saved yet. Whether it is still the same plan is told by
// the fingerprint that goes with every change.
export async function readTokenAgain(): Promise<void> {
  try {
    const html = await (await fetch('/')).text();
    token = /name="script-token" content="([0-9a-f]{64})"/.exec(html)?.[1] ?? token;
  } catch {
    // The request that follows says that the editor does not answer.
  }
}
