import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notKeptLines, printUnsaved } from './project-output.ts';
import type { NotKnown } from './project-outcome.ts';
import { refused } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';

function unsavedLine(failure: Refused | NotKnown): string {
  let stderr = '';
  const io = { stdout: { write: () => assert.fail('nothing was saved') }, stderr: { write: (text: string) => (stderr += text) } };
  assert.equal(printUnsaved(io, failure), 1);
  return stderr;
}

test('a refusal says that nothing was saved, once; an unknown end does not say it', () => {
  assert.equal(unsavedLine(refused('file_missing', 'It is gone.')), 'Not saved: It is gone.\n');
  assert.equal(unsavedLine(refused('project_busy', 'Not saved: try again.')), 'Not saved: try again.\n');
  assert.equal(unsavedLine({ status: 'unknown', message: 'It is not known.' }), 'It is not known.\n');
});

test('what is not kept is named, and the command to add the original can be copied', () => {
  assert.deepEqual(notKeptLines({ files: [], original: 'none' }, 'job'), []);
  assert.deepEqual(notKeptLines({ files: ['voice.json', 'voice/'], original: 'not_kept' }, "Ann's job"), [
    'Not kept, so only in this folder: voice.json, voice/',
    String.raw`The original PowerPoint file is not kept; to add it, run: npm run cli -- project save 'Ann'\''s job' --original <deck.pptx>`,
  ]);
});
