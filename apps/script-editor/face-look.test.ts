// The setting "Your face in the video": when it is there, and what it offers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PRESENTER_CORNERS, PRESENTER_SIZES } from '../../packages/render/src/presenter-layout.ts';
import { choiceAfterUpdate, CORNER_NAMES, hasFaceTake, SIZE_NAMES } from './page/recording/face-look.ts';

test('every corner and size of the video can be chosen', () => {
  assert.deepEqual(Object.keys(CORNER_NAMES).sort(), [...PRESENTER_CORNERS].sort());
  assert.deepEqual(Object.keys(SIZE_NAMES).sort(), [...PRESENTER_SIZES].sort());
});

test('the setting is there only when a take has a face', () => {
  const picture = { url: '/files/v', width: 1280, height: 720 };
  assert.equal(hasFaceTake([]), false);
  assert.equal(hasFaceTake([{ takes: [] }, { takes: [{ video: null }] }]), false);
  assert.equal(hasFaceTake([{ takes: [{ video: null }] }, { takes: [{ video: null }, { video: picture }] }]), true);
});

test('a choice that is not saved yet stays, unless the saved one has changed', () => {
  const saved = { corner: 'bottom_right', size: 'medium' } as const;
  const chosen = { corner: 'top_left', size: 'medium' } as const;
  assert.deepEqual(choiceAfterUpdate(null, null, null, saved), saved);
  assert.deepEqual(choiceAfterUpdate(chosen, saved, null, { ...saved }), chosen);
  const savedElsewhere = { corner: 'top_right', size: 'large' } as const;
  assert.deepEqual(choiceAfterUpdate(chosen, saved, null, savedElsewhere), savedElsewhere);
});

test('a choice made while an earlier one is being saved stays', () => {
  const before = { corner: 'bottom_right', size: 'medium' } as const;
  const sent = { corner: 'top_left', size: 'medium' } as const;
  const chosenMeanwhile = { corner: 'bottom_left', size: 'medium' } as const;
  assert.deepEqual(choiceAfterUpdate(chosenMeanwhile, before, sent, { ...sent }), chosenMeanwhile);
  // Something else was saved, and not what this page has sent.
  const savedElsewhere = { corner: 'top_right', size: 'large' } as const;
  assert.deepEqual(choiceAfterUpdate(chosenMeanwhile, before, sent, savedElsewhere), savedElsewhere);
});
