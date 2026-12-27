// Of several questions, only the answer to the last one is shown.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askForNewest } from './page/player/newest-answer.ts';

test('an older answer never replaces a newer one, in whichever order they come', async () => {
  const answers: ((answer: string) => void)[] = [];
  const shown: string[] = [];
  const ask = askForNewest<string>(() => new Promise((resolve) => answers.push(resolve)), (answer) => shown.push(answer));
  const first = ask();
  const second = ask();
  answers[1]?.('second');
  await second;
  answers[0]?.('first');
  await first;
  const third = ask();
  const fourth = ask();
  answers[2]?.('third');
  await third;
  assert.deepEqual(shown, ['second']);
  answers[3]?.('fourth');
  await fourth;
  assert.deepEqual(shown, ['second', 'fourth']);
});
