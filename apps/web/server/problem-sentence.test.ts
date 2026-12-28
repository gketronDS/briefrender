import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sentenceWithoutFolder } from './problem-sentence.ts';

test('the path of the folder is left out, with a file behind it and alone', () => {
  const folder = '/videos/.new-video-1';
  assert.equal(sentenceWithoutFolder(`Cannot read ${folder}/plan.json (ENOENT)`, folder), 'Cannot read plan.json (ENOENT)');
  assert.equal(sentenceWithoutFolder(`Cannot write output: ${folder} (ENOSPC)`, folder), 'Cannot write output: the folder of the video (ENOSPC)');
});
