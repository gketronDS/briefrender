import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LocalFile } from '../../../packages/server/src/projects/deck-files.ts';
import type { FoundVoiceTracks } from '../../../packages/server/src/projects/find-voice-tracks.ts';
import type { OpenedFile, OpenedVoice } from '../../../packages/server/src/projects/open-project.ts';
import { refused } from './project-refusal.ts';
import type { FolderVoice } from './voice-in-folder.ts';
import { compareVoice } from './voice-state.ts';

// A file whose hash is simply its content.
const local = (path: string, sha256: string): LocalFile => ({ path, sha256, sourcePath: path, sizeBytes: 1, mediaType: 'audio/wav' });
const stored = (path: string, sha256: string): OpenedFile => ({ path, object: { key: sha256, sha256, sizeBytes: 1, mediaType: 'audio/wav' } });

function folderWith(voiceText: string, files: LocalFile[] = [], clips: LocalFile[] = []): FolderVoice {
  const prepared = { voiceText, voiceSha256: voiceText, files, leftOut: [], notNamed: [] };
  return { track: { status: 'ready', prepared }, clips, leftBehind: [] };
}
const savedTrack = (number: number, voiceText: string, files: OpenedFile[] = []): OpenedVoice => ({ id: `track-${number}`, number, voiceText, files });

const SILENT: FolderVoice = { track: { status: 'none' }, clips: [], leftBehind: [] };
const NOTHING: FoundVoiceTracks = { startedFrom: null, newest: null, paidClips: [], everKept: [], filesOfTracks: [] };
const [ann, bob] = [savedTrack(1, 'Ann'), savedTrack(2, 'Bob')];

// The status, and the numbers of the track the folder is or came from and of a newer one.
function stateOf(voice: FolderVoice, saved: Partial<FoundVoiceTracks>) {
  const { status, track, newerTrack } = compareVoice(voice, { ...NOTHING, ...saved });
  return [status, track?.number, newerTrack?.number];
}

test('a voice is the same, changed, gone or never there', () => {
  assert.deepEqual(stateOf(SILENT, {}), ['none', undefined, undefined]);
  assert.deepEqual(stateOf(folderWith('Ann'), {}), ['changed', undefined, undefined]);
  assert.deepEqual(stateOf(folderWith('Ann'), { startedFrom: ann, newest: ann }), ['same', 1, undefined]);
  assert.deepEqual(stateOf(folderWith('Cat'), { startedFrom: ann, newest: ann }), ['changed', 1, undefined]);
  assert.deepEqual(stateOf(SILENT, { startedFrom: ann, newest: ann }), ['gone', 1, undefined]);
  const unusable: FolderVoice = { ...SILENT, track: refused('file_missing', 'It is gone.') };
  assert.deepEqual(stateOf(unusable, { startedFrom: ann, newest: ann }), ['unusable', 1, undefined]);
});

test('a newer track is known, and a folder that holds it already has nothing to save', () => {
  assert.deepEqual(stateOf(folderWith('Ann'), { startedFrom: ann, newest: bob }), ['same', 1, 2]);
  assert.deepEqual(stateOf(folderWith('Cat'), { startedFrom: ann, newest: bob }), ['changed', 1, 2]);
  assert.deepEqual(stateOf(folderWith('Bob'), { startedFrom: ann, newest: bob }), ['same', 2, undefined]);
  assert.deepEqual(stateOf(folderWith('Bob'), { newest: bob }), ['same', 2, undefined]);
  assert.deepEqual(stateOf(SILENT, { newest: bob }), ['none', undefined, 2]);
});

test('word times that changed, came or went under the same voice.json are a change', () => {
  const saved = savedTrack(1, 'Ann', [stored('a.mp3', 'sound'), stored('a.json', 'times')]);
  const statusWith = (...files: LocalFile[]) => stateOf(folderWith('Ann', files), { startedFrom: saved, newest: saved })[0];
  assert.equal(statusWith(local('a.json', 'times'), local('a.mp3', 'sound')), 'same');
  assert.equal(statusWith(local('a.mp3', 'sound'), local('a.json', 'other times')), 'changed');
  assert.equal(statusWith(local('a.mp3', 'sound')), 'changed');
});

test('a paid clip that is not kept as it is now is new, with or without a voice', () => {
  const clips = [local('kept.mp3', '1'), local('edited.mp3', '2'), local('new.mp3', '3')];
  const paidClips = [stored('kept.mp3', '1'), stored('edited.mp3', 'before'), stored('elsewhere.mp3', '4')];
  assert.deepEqual(compareVoice({ ...SILENT, clips }, { ...NOTHING, paidClips }).newClips, ['edited.mp3', 'new.mp3']);
});

test('an older clip that any voice of the project uses is not new, unless it was never kept as a clip', () => {
  const clips = [local('s1.mp3', 'before')];
  const paidClips = [stored('s1.mp3', 'edited')];
  const everKept = [{ path: 's1.mp3', sha256: 'before' }, { path: 's1.mp3', sha256: 'edited' }];
  const filesOfTracks = everKept.slice(0, 1);
  const newClipsWith = (changes: Partial<FoundVoiceTracks>) => (
    compareVoice({ ...SILENT, clips }, { ...NOTHING, paidClips, everKept, filesOfTracks, ...changes }).newClips);
  assert.deepEqual(newClipsWith({}), []);
  assert.deepEqual(newClipsWith({ everKept: everKept.slice(1) }), ['s1.mp3']);
  assert.deepEqual(newClipsWith({ filesOfTracks: [] }), ['s1.mp3']);
  assert.deepEqual(newClipsWith({ filesOfTracks: [{ path: 's2.mp3', sha256: 'before' }] }), ['s1.mp3']);
});

test("an older clip is named only when the folder's own voice does not use it", () => {
  const clip = local('s1.mp3', 'before');
  const kept = { path: 's1.mp3', sha256: 'before' };
  const saved = { ...NOTHING, paidClips: [stored('s1.mp3', 'edited')], everKept: [kept], filesOfTracks: [kept] };
  assert.deepEqual(compareVoice(folderWith('Ann', [clip], [clip]), saved).olderClips, []);
  assert.deepEqual(compareVoice(folderWith('Ann', [local('s1.mp3', 'other')], [clip]), saved).olderClips, ['s1.mp3']);
  assert.deepEqual(compareVoice({ ...SILENT, clips: [clip] }, saved).olderClips, ['s1.mp3']);
  assert.deepEqual(compareVoice({ ...SILENT, clips: [clip] }, NOTHING).olderClips, []);
});
