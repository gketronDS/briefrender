// Every request the page makes. A request never throws: whatever goes wrong comes back as a
// refusal with sentences to show.
import type { CheckRequest, DownloadReply, FreeVoiceRequest, PlayerReply, PrepareVideoRequest, Refusal, SaveRequest, StartReply, VideoRunView, ViewReply, VoicePreviewReply, VoicePreviewRequest, VoiceRunView, VoiceSendRequest } from '../script-types.ts';

// What the server wrote into the page.
function pageSetting(name: string): string {
  return document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? '';
}
const token = pageSetting('script-token');
// Stands before every address of this video, because the web app serves several.
const prefix = pageSetting('script-prefix');

function noAnswer(message: string): Refusal {
  return { ok: false, reason: 'no_answer', messages: [message] };
}

async function ask<Reply>(path: string, options: RequestInit): Promise<Reply | Refusal> {
  let response: Response;
  try {
    response = await fetch(`${prefix}${path}`, options);
  } catch {
    return noAnswer('The editor does not answer. Was it ended in the terminal? Your text is still on this page: copy it before you close or reload.');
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
export const readDownload = () => ask<DownloadReply>('/api/download', {});
export const readVideoRun = () => ask<VideoRunView>('/api/download/run', {});
export const saveScenes = (save: SaveRequest) => change<ViewReply>('/api/save', save);
export const checkScenes = (check: CheckRequest) => change<ViewReply>('/api/check', check);
export const previewVoice = (preview: VoicePreviewRequest) => change<VoicePreviewReply>('/api/voice/preview', preview);
export const sendVoice = (send: VoiceSendRequest) => change<StartReply>('/api/voice/send', send);
export const makeFreeVoice = (request: FreeVoiceRequest) => change<StartReply>('/api/voice/free', request);
export const prepareVideo = (request: PrepareVideoRequest) => change<StartReply>('/api/download/prepare', request);
export const stopVideo = () => change<StartReply>('/api/download/stop', {});
