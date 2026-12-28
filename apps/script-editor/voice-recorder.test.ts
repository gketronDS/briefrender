// Which microphone the recorder asks the browser for.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askForMicrophone } from './page/recording/voice-recorder.ts';

const stream = {} as MediaStream;
const wanted = (): boolean => true;
const refusal = (name: string): Error => Object.assign(new Error('refused'), { name });

// A browser that refuses the first requests with these errors. It notes how each asked for the device.
function makeBrowser(...refusals: string[]) {
  const asked: unknown[] = [];
  async function ask({ audio }: MediaStreamConstraints): Promise<MediaStream> {
    asked.push((audio as MediaTrackConstraints).deviceId);
    const name = refusals.shift();
    if (name !== undefined) {
      throw refusal(name);
    }
    return stream;
  }
  return { ask, asked };
}

test('the chosen microphone is insisted on', async () => {
  const { ask, asked } = makeBrowser();
  assert.equal(await askForMicrophone('mic-2', ask, wanted), stream);
  assert.deepEqual(asked, [{ exact: 'mic-2' }]);
});

test('a chosen microphone that is not connected gives way to another', async () => {
  const { ask, asked } = makeBrowser('OverconstrainedError');
  assert.equal(await askForMicrophone('mic-2', ask, wanted), stream);
  assert.deepEqual(asked, [{ exact: 'mic-2' }, { ideal: 'mic-2' }]);
});

test('without a choice the browser takes its own, and any other refusal is not asked again', async () => {
  const free = makeBrowser();
  await askForMicrophone('', free.ask, wanted);
  assert.deepEqual(free.asked, [undefined]);
  const refused = makeBrowser('NotAllowedError');
  await assert.rejects(askForMicrophone('mic-2', refused.ask, wanted), { name: 'NotAllowedError' });
  assert.equal(refused.asked.length, 1);
});

test('after the person has closed the recorder no other microphone is asked for', async () => {
  const { ask, asked } = makeBrowser('OverconstrainedError');
  await assert.rejects(askForMicrophone('mic-2', ask, () => false), { name: 'OverconstrainedError' });
  assert.equal(asked.length, 1);
});
