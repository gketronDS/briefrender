// What becomes of a recording with a picture on its way to the server.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { FlowEvent } from './page/recording/take-flow.ts';
import type { RecordedTake } from './page/recording/take-saver.ts';
import type { Recording } from './page/recording/voice-recorder.ts';

// All that server-calls.ts takes from the browser besides fetch: the token in the page.
Object.assign(globalThis, { document: { querySelector: () => null } });
const { makeTakeSaver } = await import('./page/recording/take-saver.ts');
const realFetch = globalThis.fetch;
after(() => (globalThis.fetch = realFetch));

const scene = { id: 'scn_01', name: 'Scene 1', text: 'Words.', savedText: 'Words.', plannedSeconds: 4, wordsPerSecond: 2.5 };
const take: RecordedTake = { id: 'one', scene, wordsSha256: 'words', end: 'done', isSilent: false, recording: null };
const filmed: Recording = { content: new Blob(['film']), type: 'video/webm;codecs=vp8,opus', extension: 'webm', hasPicture: true };
const host = { fingerprint: () => 'plan', sceneToRecord: () => ({ isSaved: true, canRecord: true, wordsSha256: 'words' }), showView: () => undefined, loadPlan: async () => null, say: () => undefined };

// A server whose video shows the face, or does not, once the take is in use.
async function save(recording: Recording, faceInVideo: 'shown' | 'none', notes: string[] = []) {
  const requests: { path: string; type: string | null; body: unknown }[] = [];
  globalThis.fetch = async (address, options) => {
    const path = String(address);
    requests.push({ path, type: new Headers(options?.headers).get('content-type'), body: options?.body });
    const isUse = path === '/api/take/use';
    const takes = [{ number: 1, url: '/files/sound', forTheseWords: true, video: { url: '/files/picture', width: 1280, height: 720 } }];
    const view = { scenes: [{ id: 'scn_01', takes, face: isUse ? faceInVideo : 'none' }] };
    return Response.json({ ok: true, take: 1, view, notes: isUse ? notes : [] });
  };
  const events: FlowEvent[] = [];
  await makeTakeSaver(host, (event) => void events.push(event)).save(take, recording);
  return { requests, events };
}

test('a recording with a picture is sent as video, and used at once with its face', async () => {
  const { requests, events } = await save(filmed, 'shown');
  assert.deepEqual(requests.map(({ path, type }) => [path, type]), [['/api/take', filmed.type], ['/api/take/use', 'application/json']]);
  assert.equal(JSON.parse(String(requests[1]?.body)).show_face, true);
  assert.deepEqual(events.map(({ kind }) => kind), ['saved', 'use_began', 'used']);
  assert.ok(events[0]?.kind === 'saved');
  assert.deepEqual([events[0].saved.face, events[0].saved.videoUrl], ['not_shown', '/files/picture']);
  assert.deepEqual(events[2], { kind: 'used', face: 'shown', notes: [] });
});

test('when the video does not show the face, the reason of the server is kept', async () => {
  const { events } = await save(filmed, 'none', ['The face is not shown: the file is gone.']);
  assert.deepEqual(events.at(-1), { kind: 'used', face: 'not_shown', notes: ['The face is not shown: the file is gone.'] });
  const voice: Recording = { ...filmed, type: 'audio/webm', hasPicture: false };
  assert.deepEqual((await save(voice, 'none')).events.at(-1), { kind: 'used', face: 'none', notes: [] });
});

test('a recording that the server would refuse for its size is not sent', async () => {
  const tooLarge = { ...filmed, content: { size: 300_000_001 } as Blob };
  const { requests, events } = await save(tooLarge, 'shown');
  assert.deepEqual(requests, []);
  assert.ok(events[0]?.kind === 'save_failed');
  assert.equal(events[0].problem.remedy, 'only_download');
});
