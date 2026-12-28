// The microphone and the camera that the browser remembers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeRememberedDevices } from './page/recording/remembered-devices.ts';

test('the chosen microphone and camera are remembered apart', () => {
  const values = new Map([['teleprompter-microphone', 'mic-1']]);
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
  const devices = makeRememberedDevices(() => storage);
  assert.deepEqual([devices.read('microphone'), devices.read('camera')], ['mic-1', '']);
  devices.write('camera', 'cam-2');
  assert.deepEqual([devices.read('microphone'), devices.read('camera')], ['mic-1', 'cam-2']);
  // The browser gives no id while it hides its devices: that is no choice.
  devices.write('camera', '');
  assert.equal(devices.read('camera'), 'cam-2');
});

test('a browser that refuses to store anything still keeps the choice as long as the page is open', () => {
  const devices = makeRememberedDevices(() => {
    throw new Error('not allowed');
  });
  assert.equal(devices.read('camera'), '');
  devices.write('camera', 'cam-2');
  assert.equal(devices.read('camera'), 'cam-2');
});
