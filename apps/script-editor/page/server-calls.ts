// Every request the page makes. A request never throws: whatever goes wrong comes back as a
// refusal with sentences to show.
import type { CheckRequest, DownloadReply, FreeVoiceRequest, PlayerReply, PrepareVideoRequest, PresenterRequest, Refusal, SaveRequest, ScriptView, StartReply, TakeChoiceRequest, TakeClearRequest, TakeSavedReply, VideoRunView, ViewReply, VoicePreviewReply, VoicePreviewRequest, VoiceRunView, VoiceSendRequest } from '../script-types.ts';

// What the server wrote into the page.
function pageSetting(name: string): string {
  return document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? '';
}
let token = pageSetting('script-token');
// Stands before every address of this video, because the web app serves several.
const prefix = pageSetting('script-prefix');
// The job folder of this page: that of the first view it got. It stays the same for as long as the
// page is open, so nothing typed or recorded here can reach another folder.
let pageJobId: string | null = null;

// Longer than all time limits of the server together, to receive and convert a recording without and
// with a picture. If the page gave up earlier, a new try would only hear that the editor is busy.
const LONGEST_SAVE_MS = 300_000;
const LONGEST_PICTURE_SAVE_MS = 660_000;
const LONGEST_USE_MS = 30_000;
const LONGEST_READ_MS = 20_000;

function noAnswer(message: string): Refusal {
  return { ok: false, reason: 'no_answer', messages: [message] };
}

const NO_ANSWER = 'The editor does not answer. Was it ended in the terminal? Your text is still on this page: copy it before you close or reload.';
const NO_ANSWER_TO_TAKE = 'The editor does not answer. Was it ended in the terminal? Start it there again with the same port, then press “Try again”. Until then the recording is only on this page.';

async function ask<Reply>(path: string, options: RequestInit, sentence = NO_ANSWER): Promise<Reply | Refusal> {
  let response: Response;
  try {
    response = await fetch(`${prefix}${path}`, options);
  } catch {
    return noAnswer(sentence);
  }
  try {
    return (await response.json()) as Reply | Refusal;
  } catch {
    if (options.signal?.aborted === true) {
      return noAnswer(sentence);
    }
    return noAnswer(`The editor gave an answer this page cannot read (status ${response.status}).`);
  }
}

function changeHeaders(contentType: string): Record<string, string> {
  const headers = { 'content-type': contentType, 'x-script-token': token };
  return pageJobId === null ? headers : { ...headers, 'x-script-job': pageJobId };
}

function change<Reply>(path: string, body: unknown, signal: AbortSignal | null = null): Promise<Reply | Refusal> {
  return ask<Reply>(path, { method: 'POST', headers: changeHeaders('application/json'), body: JSON.stringify(body), signal });
}

async function readTokenAgain(): Promise<void> {
  try {
    const html = await (await fetch(`${prefix}/`, { signal: AbortSignal.timeout(LONGEST_READ_MS) })).text();
    token = /name="script-token" content="([0-9a-f]{64})"/.exec(html)?.[1] ?? token;
  } catch {
    // The refusal that the page already has is shown.
  }
}

// An editor that was ended and started again has a new token and refuses the old one. A reload of
// the page would fetch the new one too, but would lose a recording that is not saved yet. So `send`
// is called once more when there is a new token. That it is still the same folder and the same plan
// is told by the job id and the fingerprint that go with it.
async function askAlsoAfterRestart<Reply extends { ok: true }>(send: () => Promise<Reply | Refusal>): Promise<Reply | Refusal> {
  const reply = await send();
  if (reply.ok || reply.reason !== 'refused') {
    return reply;
  }
  const refusedToken = token;
  await readTokenAgain();
  return token === refusedToken ? reply : send();
}

export async function readScript(signal: AbortSignal | null = null): Promise<ViewReply> {
  const reply = await ask<ViewReply>('/api/script', { signal });
  if (reply.ok) {
    pageJobId ??= reply.view.jobId;
  }
  return reply;
}

// For a take that waits: it must not wait for ever.
export const readScriptSoon = () => readScript(AbortSignal.timeout(LONGEST_READ_MS));
export const isOfThisPage = (view: ScriptView) => view.jobId === pageJobId;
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
export const useTake = (choice: TakeChoiceRequest) =>
  askAlsoAfterRestart<Exclude<ViewReply, Refusal>>(() => change('/api/take/use', choice, AbortSignal.timeout(LONGEST_USE_MS)));
export const clearTake = (clear: TakeClearRequest) => change<ViewReply>('/api/take/clear', clear);
export const savePresenter = (look: PresenterRequest) => change<ViewReply>('/api/presenter', look);

// A recording, and what was read in it.
export interface TakeUpload {
  // Another one for each recording, and the same when it is sent again.
  id: string;
  content: Blob;
  type: string;
  hasPicture: boolean;
  sceneId: string;
  wordsSha256: string;
  fingerprint: string;
}

export function sendTake({ id, content, type, hasPicture, sceneId, wordsSha256, fingerprint }: TakeUpload): Promise<TakeSavedReply> {
  const longestMs = hasPicture ? LONGEST_PICTURE_SAVE_MS : LONGEST_SAVE_MS;
  return askAlsoAfterRestart<Exclude<TakeSavedReply, Refusal>>(() => {
    const headers = { ...changeHeaders(type), 'x-take-recording': id, 'x-take-scene': sceneId, 'x-take-words': wordsSha256, 'x-take-plan': fingerprint };
    return ask('/api/take', { method: 'POST', headers, body: content, signal: AbortSignal.timeout(longestMs) }, NO_ANSWER_TO_TAKE);
  });
}
