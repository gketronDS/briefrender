// Which state follows which event while a take is recorded, saved and used.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FIRST_STATE, isBusy, isWithCamera, mayGoOnByItself, mayRecord, nextState, takeIsAtRisk } from './page/recording/take-flow.ts';
import type { FlowEvent, FlowState, SavedTake } from './page/recording/take-flow.ts';

const after = (...events: FlowEvent[]): FlowState => events.reduce(nextState, FIRST_STATE);
const READY: FlowEvent[] = [{ kind: 'microphone_asked', withCamera: false }, { kind: 'microphone_opened' }];
const RECORDING: FlowEvent[] = [...READY, { kind: 'recording_began' }];
const STOPPED: FlowEvent[] = [...RECORDING, { kind: 'recording_stopped' }];
const saved: SavedTake = { number: 3, sceneId: 'scn_01', sceneName: 'Scene 1', url: null, end: 'done', isSilent: false, isForTheseWords: true, face: 'none', videoUrl: null, notes: [] };
const USED: FlowEvent = { kind: 'used', face: 'none', notes: [] };
const problem = { lines: ['No.'], remedy: 'try_again' as const };

test('a take goes from the microphone to the audio of the scene', () => {
  assert.deepEqual([FIRST_STATE.microphone.kind, mayRecord(FIRST_STATE)], ['off', false]);
  assert.equal(mayRecord(after(READY[0] as FlowEvent)), false);
  assert.equal(mayRecord(after(...READY)), true);
  assert.equal(after(...RECORDING).take.kind, 'recording');
  assert.equal(after(...STOPPED).take.kind, 'saving');
  const using = after(...STOPPED, { kind: 'saved', saved }, { kind: 'use_began' });
  assert.deepEqual([using.take.kind, isBusy(using), takeIsAtRisk(using), mayGoOnByItself(using)], ['using', true, false, false]);
  const used = nextState(using, USED);
  assert.deepEqual(used.take, { kind: 'saved', saved, use: 'used', problem: null });
  assert.ok(mayGoOnByItself(used) && mayRecord(used) && !isBusy(used));
});

test('a take that is only on the page is at risk, and nothing replaces it', () => {
  for (const events of [RECORDING, STOPPED, [...STOPPED, { kind: 'save_failed', problem }]] as FlowEvent[][]) {
    const state = after(...events);
    assert.ok(takeIsAtRisk(state));
    assert.ok(!mayRecord(state) && !mayGoOnByItself(state));
    // Neither a new recording nor the way back to practising.
    assert.equal(nextState(state, { kind: 'recording_began' }), state);
    assert.equal(nextState(state, { kind: 'practice_chosen' }), state);
  }
  const failed = after(...STOPPED, { kind: 'save_failed', problem });
  assert.equal(nextState(failed, { kind: 'save_began' }).take.kind, 'saving');
  const thrownAway = nextState(failed, { kind: 'thrown_away' });
  assert.deepEqual([thrownAway.take.kind, mayRecord(thrownAway), mayGoOnByItself(thrownAway)], ['nothing_kept', true, false]);
  // A take that is being saved cannot be thrown away.
  const saving = after(...STOPPED);
  assert.equal(nextState(saving, { kind: 'thrown_away' }), saving);
  assert.deepEqual(nextState(saving, { kind: 'nothing_recorded', why: 'too_short' }).take, { kind: 'nothing_kept', why: 'too_short' });
});

test('a save that takes long is still a save', () => {
  const slow = after(...STOPPED, { kind: 'save_is_slow' });
  assert.deepEqual(slow.take, { kind: 'saving', isSlow: true });
  assert.ok(takeIsAtRisk(slow) && isBusy(slow) && !mayRecord(slow));
  assert.equal(nextState(slow, { kind: 'saved', saved }).take.kind, 'saved');
  // The next try begins without the notice, and one that comes too late changes nothing.
  const again = nextState(nextState(slow, { kind: 'save_failed', problem }), { kind: 'save_began' });
  assert.deepEqual(again.take, { kind: 'saving', isSlow: false });
  const kept = nextState(slow, { kind: 'saved', saved });
  assert.equal(nextState(kept, { kind: 'save_is_slow' }), kept);
});

test('a take that is saved but not used stops the run, and can be used later', () => {
  const kept = after(...STOPPED, { kind: 'saved', saved });
  assert.deepEqual(kept.take, { kind: 'saved', saved, use: 'not_used', problem: null });
  assert.ok(!takeIsAtRisk(kept) && mayRecord(kept) && !mayGoOnByItself(kept));
  const failed = nextState(nextState(kept, { kind: 'use_began' }), { kind: 'use_failed', problem });
  assert.deepEqual(failed.take, { kind: 'saved', saved, use: 'not_used', problem });
  assert.equal(nextState(nextState(failed, { kind: 'use_began' }), USED).take.kind, 'saved');
});

test('losing the microphone does not lose the take', () => {
  const lost = after(...RECORDING, { kind: 'microphone_failed', problem: 'Gone.' }, { kind: 'recording_stopped' });
  assert.deepEqual([lost.microphone, lost.take.kind], [{ kind: 'failed', withCamera: false, problem: 'Gone.' }, 'saving']);
  const kept = nextState(lost, { kind: 'saved', saved });
  assert.equal(mayRecord(kept), false);
  assert.equal(mayRecord(nextState(nextState(kept, { kind: 'microphone_asked', withCamera: false }), { kind: 'microphone_opened' })), true);
});

test('closing turns the devices off and leaves the take as it is', () => {
  const filming: FlowEvent[] = [{ kind: 'microphone_asked', withCamera: true }, { kind: 'microphone_opened' }, { kind: 'recording_began' }, { kind: 'recording_stopped' }];
  for (const [first, withCamera] of [[STOPPED, false], [filming, true]] as const) {
    const saving = after(...first);
    const released = nextState(saving, { kind: 'devices_released' });
    assert.deepEqual(released, { microphone: { kind: 'released', withCamera }, take: { kind: 'saving', isSlow: false } });
    assert.equal(isWithCamera(released), withCamera);
    // The save fails: the take waits, and the devices stay off.
    const unsaved = nextState(released, { kind: 'save_failed', problem });
    assert.deepEqual([unsaved.microphone.kind, unsaved.take.kind], ['released', 'unsaved']);
    // Nothing is recorded until the person has opened them again.
    const kept = nextState(nextState(unsaved, { kind: 'save_began' }), { kind: 'saved', saved });
    assert.equal(mayRecord(kept), false);
    assert.equal(mayRecord(nextState(nextState(kept, { kind: 'microphone_asked', withCamera }), { kind: 'microphone_opened' })), true);
  }
  assert.equal(nextState(FIRST_STATE, { kind: 'devices_released' }), FIRST_STATE);
});

test('an answer about the microphone that comes too late changes nothing', () => {
  const practising = after({ kind: 'microphone_asked', withCamera: false }, { kind: 'practice_chosen' });
  assert.deepEqual(practising, FIRST_STATE);
  assert.equal(nextState(practising, { kind: 'microphone_opened' }), practising);
  assert.equal(nextState(practising, { kind: 'microphone_failed', problem: 'No.' }), practising);
});

test('the camera is asked for only with its own choice, and stays chosen when it fails', () => {
  assert.equal(isWithCamera(FIRST_STATE), false);
  assert.equal(isWithCamera(after(...RECORDING)), false);
  const filming = after({ kind: 'microphone_asked', withCamera: true }, { kind: 'microphone_opened' });
  assert.ok(isWithCamera(filming) && mayRecord(filming));
  const lost = nextState(nextState(filming, { kind: 'recording_began' }), { kind: 'microphone_failed', problem: 'Gone.' });
  assert.ok(isWithCamera(lost) && !mayRecord(lost));
  assert.equal(lost.take.kind, 'recording');
  // From face to voice, also after a refusal.
  const soundOnly = nextState(after({ kind: 'microphone_asked', withCamera: true }, { kind: 'microphone_failed', problem: 'No.' }), { kind: 'microphone_asked', withCamera: false });
  assert.deepEqual(soundOnly.microphone, { kind: 'asking', withCamera: false });
});

test('a face that is not shown stops the run, and says why', () => {
  const filmed: SavedTake = { ...saved, face: 'not_shown', notes: ['Damaged.'] };
  const using = after(...STOPPED, { kind: 'saved', saved: filmed }, { kind: 'use_began' });
  const shown = nextState(using, { kind: 'used', face: 'shown', notes: [] });
  assert.ok(mayGoOnByItself(shown));
  const notShown = nextState(using, { kind: 'used', face: 'not_shown', notes: ['The file is gone.'] });
  assert.equal(mayGoOnByItself(notShown), false);
  assert.ok(notShown.take.kind === 'saved' && notShown.take.use === 'used');
  assert.deepEqual(notShown.take.saved.notes, ['Damaged.', 'The file is gone.']);
});
