import assert from 'node:assert/strict';
import { test } from 'node:test';
import { missingLines, notKeptLines, printNothingNow, printUnsaved } from './project-output.ts';
import { reportOutcome } from './project-outcome.ts';
import type { FailedSave } from './project-outcome.ts';
import { refused } from './project-refusal.ts';

type Failure = Parameters<typeof printNothingNow>[1];

function unsavedLines(failure: Failure, earlierSave: FailedSave['earlierSave']): string {
  let stderr = '';
  const io = { stdout: { write: () => assert.fail('nothing was saved') }, stderr: { write: (text: string) => (stderr += text) } };
  assert.equal(printUnsaved(io, { ...failure, earlierSave }), 1);
  return stderr;
}

const NONE = { status: 'none' } as const;
const NOT_KNOWN: Failure = { status: 'unknown', message: 'It is not known.' };
const UNAVAILABLE = reportOutcome({ status: 'unavailable' }) as Failure;

test('a refusal says that nothing was saved, once; an unknown end does not say it', () => {
  assert.equal(unsavedLines(refused('file_missing', 'It is gone.'), NONE), 'Not saved: It is gone.\n');
  assert.equal(unsavedLines(refused('project_busy', 'Not saved: try again.'), NONE), 'Not saved: try again.\n');
  assert.equal(unsavedLines(NOT_KNOWN, NONE), 'It is not known.\n');
  assert.doesNotMatch(unsavedLines(UNAVAILABLE, NONE), /Not saved/);
});

test('nothing is called "not saved" while an earlier save is not known', () => {
  const lines = unsavedLines(refused('project_busy', 'Not saved: try again.'), { status: 'not_known' });
  assert.equal(lines, 'Nothing was saved now: try again.\nIf an earlier try ended without an answer, it is still not known whether that one was saved.\n');
  assert.equal(unsavedLines(UNAVAILABLE, { status: 'not_known' }), unsavedLines(UNAVAILABLE, NONE));
});

test('an earlier save that was found is named with its version, whatever happened then', () => {
  const found = { status: 'found', versionNumber: 2 } as const;
  const first = 'The earlier save worked: it is version 2.\n';
  const later = 'Changes made since then, if there are any, were not saved';
  assert.equal(unsavedLines(refused('stale_version', 'Not saved: it is old.'), found), `${first}${later}: it is old.\n`);
  assert.equal(unsavedLines(UNAVAILABLE, found), `${first}${later}: the database cannot be reached.\n`);
  assert.equal(unsavedLines(NOT_KNOWN, found), `${first}About the changes made since then: It is not known.\n`);
});

test('what is not kept is named, and the command to add the original can be copied', () => {
  assert.deepEqual(notKeptLines({ files: [], voiceFiles: [], original: 'none' }, 'job'), []);
  assert.deepEqual(notKeptLines({ files: ['video.mp4', 'plan-cost.json'], voiceFiles: ['voice/old take.wav'], original: 'not_kept' }, "Ann's job"), [
    'Not kept, so only in this folder: video.mp4, plan-cost.json, "voice/old take.wav"',
    String.raw`The original PowerPoint file of this deck is not kept; to add it, run: npm run cli -- project save 'Ann'\''s job' --original <deck.pptx>`,
  ]);
});

test('missing files that the folder holds come with the advice to save, and the others apart from them', () => {
  assert.deepEqual(missingLines({ inFolder: [], elsewhere: [] }, 'job'), []);
  const held = [
    'Missing from the objects folder, so keep your folder: "a.png"',
    'If BRIEFRENDER_OBJECTS_FOLDER names the right folder, this stores them again: npm run cli -- project save job',
  ];
  const notHeld = ['Missing from the objects folder, and saving your folder does not store them again: "b.mp3"'];
  assert.deepEqual(missingLines({ inFolder: ['a.png'], elsewhere: [] }, 'job'), held);
  assert.deepEqual(missingLines({ inFolder: [], elsewhere: ['b.mp3'] }, 'job'), notHeld);
  assert.deepEqual(missingLines({ inFolder: ['a.png'], elsewhere: ['b.mp3'] }, 'job'), [...held, ...notHeld]);
});
