// Which microphone and camera the recorder asks the browser for, and which can be chosen.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askForDevices, listDevices } from './page/recording/voice-recorder.ts';

const stream = {} as MediaStream;
const refusal = (name: string): Error => Object.assign(new Error('refused'), { name });
const exactIdOf = (wish: boolean | MediaTrackConstraints | undefined): string | null => {
  const deviceId = typeof wish === 'object' ? wish.deviceId : undefined;
  return typeof deviceId === 'object' && 'exact' in deviceId ? String(deviceId.exact) : null;
};

// A browser with these devices. It notes the ids that each request insists on.
function makeBrowser(connected: string[]) {
  const insisted: (string | null)[][] = [];
  async function ask({ audio, video }: MediaStreamConstraints): Promise<MediaStream> {
    const ids = [exactIdOf(audio), exactIdOf(video)];
    insisted.push(ids);
    if (ids.some((id) => id !== null && !connected.includes(id))) {
      throw refusal('OverconstrainedError');
    }
    return stream;
  }
  return { ask, insisted };
}
const always = (): boolean => true;
const CHOSEN = { microphoneId: 'mic-2', withCamera: true, cameraId: 'cam-2' };

test('the chosen microphone and camera are insisted on', async () => {
  const { ask, insisted } = makeBrowser(['mic-2', 'cam-2']);
  assert.equal(await askForDevices(CHOSEN, ask, always), stream);
  assert.deepEqual(insisted, [['mic-2', 'cam-2']]);
});

test('a device that is not connected gives way, and the other choice still holds', async () => {
  for (const [connected, last] of [[['mic-2'], ['mic-2', null]], [['cam-2'], [null, 'cam-2']], [[], [null, null]]] as [string[], (string | null)[]][]) {
    const { ask, insisted } = makeBrowser(connected);
    assert.equal(await askForDevices(CHOSEN, ask, always), stream);
    assert.deepEqual(insisted.at(-1), last);
  }
  const { ask, insisted } = makeBrowser([]);
  await askForDevices({ ...CHOSEN, withCamera: false }, ask, always);
  assert.deepEqual(insisted.at(-1), [null, null]);
});

test('without a choice the browser takes its own, and any other refusal is not asked again', async () => {
  const { ask, insisted } = makeBrowser([]);
  await askForDevices({ microphoneId: '', withCamera: true, cameraId: '' }, ask, always);
  assert.deepEqual(insisted, [[null, null]]);
  let requests = 0;
  const refuse = async (): Promise<MediaStream> => {
    requests += 1;
    throw refusal('NotAllowedError');
  };
  await assert.rejects(askForDevices(CHOSEN, refuse, always), { name: 'NotAllowedError' });
  assert.equal(requests, 1);
});

test('once the devices are no longer wanted, the browser is not asked again', async () => {
  const { ask, insisted } = makeBrowser([]);
  let isWanted = true;
  const closeMeanwhile = (constraints: MediaStreamConstraints): Promise<MediaStream> => {
    isWanted = insisted.length === 0;
    return ask(constraints);
  };
  await assert.rejects(askForDevices(CHOSEN, closeMeanwhile, () => isWanted), { name: 'OverconstrainedError' });
  assert.equal(insisted.length, 2);
});

test('only devices that the browser names by an id can be chosen', async (t) => {
  const found = [
    { kind: 'audioinput', deviceId: 'mic-1', label: 'Desk' },
    { kind: 'audioinput', deviceId: 'communications', label: 'Desk again' },
    { kind: 'videoinput', deviceId: 'cam-1', label: '' },
    // How a browser lists a camera that it has not allowed yet.
    { kind: 'videoinput', deviceId: '', label: '' },
  ];
  const mediaDevices = { enumerateDevices: async () => found };
  Object.defineProperty(navigator, 'mediaDevices', { value: mediaDevices, configurable: true });
  t.after(() => Reflect.deleteProperty(navigator, 'mediaDevices'));
  assert.deepEqual(await listDevices(), { microphones: [{ id: 'mic-1', name: 'Desk' }], cameras: [{ id: 'cam-1', name: 'Camera 1' }] });
});

test('after the person has closed the recorder no other microphone is asked for', async () => {
  const { ask, insisted } = makeBrowser([]);
  await assert.rejects(askForDevices({ ...CHOSEN, withCamera: false }, ask, () => false), { name: 'OverconstrainedError' });
  assert.deepEqual(insisted, [['mic-2', null]]);
});
