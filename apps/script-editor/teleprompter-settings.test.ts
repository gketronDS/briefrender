// The speed and the text size that the browser remembers, also when it remembers nothing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTeleprompterSettings } from './page/recording/teleprompter-settings.ts';

function makeStorage(entries: Record<string, string> = {}) {
  const values = new Map(Object.entries(entries));
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
}

test('without a choice the pace is the plan’s and the size the middle one', () => {
  const settings = makeTeleprompterSettings(() => makeStorage());
  assert.equal(settings.wordsPerMinute(2.5), 150);
  assert.equal(settings.textSize(), 3);
});

test('a choice is still there for the next page', () => {
  const storage = makeStorage();
  const settings = makeTeleprompterSettings(() => storage);
  settings.setWordsPerMinute(185);
  settings.setTextSize(5);
  const nextPage = makeTeleprompterSettings(() => storage);
  assert.equal(nextPage.wordsPerMinute(2.5), 185);
  assert.equal(nextPage.textSize(), 5);
});

test('a stored value that is no setting is left out', () => {
  for (const value of ['', 'fast', '-5', '1e9', 'NaN', '6.5', '9999', '0']) {
    const settings = makeTeleprompterSettings(() => makeStorage({ 'teleprompter-words-per-minute': value, 'teleprompter-text-size': value }));
    assert.equal(settings.wordsPerMinute(2.5), 150, value);
    assert.equal(settings.textSize(), 3, value);
  }
});

test('a browser that refuses to store keeps the choice until the page is closed', () => {
  const refuse = () => {
    throw new Error('storage is turned off');
  };
  for (const openStorage of [refuse, () => ({ getItem: refuse, setItem: refuse })]) {
    const settings = makeTeleprompterSettings(openStorage);
    assert.equal(settings.wordsPerMinute(2.5), 150);
    settings.setWordsPerMinute(200);
    settings.setTextSize(1);
    assert.equal(settings.wordsPerMinute(2.5), 200);
    assert.equal(settings.textSize(), 1);
  }
});
