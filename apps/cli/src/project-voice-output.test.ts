import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reportOutcome } from './project-outcome.ts';
import { refused } from './project-refusal.ts';
import { printKeptVoice } from './project-voice-output.ts';
import type { KeptVoice } from './project-voice.ts';
import type { VoiceState } from './voice-state.ts';

const STATE: VoiceState = { status: 'same', track: null, newerTrack: null, newClips: [], olderClips: [] };
const UNCHANGED: KeptVoice['track'] = { status: 'unchanged', state: STATE, storedAgain: [], linkProblem: null };
const VOICE: KeptVoice = { clips: { status: 'kept', added: 0, replaced: [], replacedOfTracks: [], older: [], storedAgain: [] }, track: UNCHANGED, withoutTimes: [] };
const UNKNOWN = { status: 'unknown', message: '' } as const;

function printed(changes: Partial<KeptVoice>, recoveredTrack: number | null = null) {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const isKept = printKeptVoice(io, { voice: { ...VOICE, ...changes }, recoveredTrack, folder: 'job', projectId: 'ID' });
  return { isKept, stdout, stderr };
}

test('an unchanged voice says nothing; a kept one gives its track', () => {
  assert.deepEqual(printed({}), { isKept: true, stdout: '', stderr: '' });
  const kept = printed({ clips: { status: 'kept', added: 2, replaced: [], replacedOfTracks: [], older: [], storedAgain: [] }, track: { status: 'kept', number: 3, newerTrack: null, storedAgain: [], linkProblem: null }, withoutTimes: ['voice/a.json'] });
  assert.deepEqual(kept, {
    isKept: true,
    stdout: 'Paid voice clips, now kept with the project: 2 files.\nThe voice is kept with the project as track 3.\n'
      + 'Word times that are missing or damaged, so the voice is kept without them: "voice/a.json"\n',
    stderr: '',
  });
});

test('clips that took the place of other files are named, with the way back', () => {
  const replaced = ['voice/elevenlabs/s1.mp3'];
  assert.deepEqual(printed({ clips: { status: 'kept', added: 2, replaced, replacedOfTracks: [], older: [], storedAgain: [] } }), {
    isKept: true,
    stdout: 'Paid voice clips, now kept with the project: 2 files.\n'
      + 'The project had another file of these paid clips, and the one from your folder is now its newest: "voice/elevenlabs/s1.mp3"\n'
      + 'The other file is not deleted, but opening the project gives only the newest. If the other one is right, save the folder that holds it again.\n',
    stderr: '',
  });
});

test('a replaced file that a voice was made with needs another way back, because saving it again changes nothing', () => {
  const replaced = ['voice/elevenlabs/s1.mp3', 'voice/elevenlabs/s2.mp3'];
  const { stdout } = printed({ clips: { status: 'kept', added: 2, replaced, replacedOfTracks: replaced.slice(1), older: [], storedAgain: [] } });
  const start = 'The project had another file of these paid clips, and the one from your folder is now its newest:';
  assert.ok(stdout.endsWith(`${start} "voice/elevenlabs/s1.mp3"\n`
    + 'The other file is not deleted, but opening the project gives only the newest. If the other one is right, save the folder that holds it again.\n'
    + `${start} "voice/elevenlabs/s2.mp3"\n`
    + 'The other file is not deleted, because a voice of the project was made with it. If the other one is right, put it in the place of the one in your folder, run the voice command again, and then save your folder.\n'), stdout);
});

test('a voice that is not kept says why, and what to do about a newer one', () => {
  const broken = printed({ track: refused('file_missing', 'The file "a.wav" is missing.') });
  assert.deepEqual(broken, { isKept: false, stdout: '', stderr: 'The voice was not kept: The file "a.wav" is missing.\n' });
  const stale = printed({ track: refused('stale_voice', 'its newest is track 4.') });
  assert.match(stale.stderr, /^The voice was not kept: its newest is track 4\.\nNo file of your voice was changed\. .+ project open ID --out <new folder>\n$/);
  const lost = printed({ track: refused('version_not_found', 'The voice was not saved: there is no such version.') });
  assert.equal(lost.stderr, 'The voice was not kept: there is no such version.\n');
});

test('what is not known is never called "not kept", and an earlier voice that was found is named', () => {
  const unknown = printed({ clips: UNKNOWN, track: UNKNOWN });
  assert.equal(unknown.isKept, false);
  assert.match(unknown.stderr, /not known whether your paid voice clips were kept\. .+ project save job\n.+ not known whether the voice was kept\. /);
  const silent = reportOutcome({ status: 'unavailable' });
  assert.ok(silent.status === 'refused');
  assert.equal(printed({ clips: silent }).stderr, 'Nothing was added now to the paid clips that the project keeps: the database cannot be reached.\n');
  const recovered = printed({ track: refused('file_missing', 'It is gone.') }, 2);
  assert.equal(recovered.stdout, 'The voice of the earlier save was kept: it is track 2.\n');
  assert.equal(recovered.stderr, 'What changed in the voice since then was not kept: It is gone.\n');
});
