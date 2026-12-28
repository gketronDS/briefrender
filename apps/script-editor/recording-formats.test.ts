// Which format a recording gets, and that the page sends nothing the server would refuse.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_CLIP_BYTES } from '../media-executor/src/voice/voice-file.ts';
import { chooseFormat, LARGEST_RECORDING_BYTES, VIDEO_BITS_PER_SECOND, whyTooLarge } from './page/recording/recording-formats.ts';
import { TAKE_LIMITS } from './page/recording/take-clock.ts';
import { RECORDING_TYPES } from './request-guard.ts';
import { MAX_CAMERA_UPLOAD_BYTES } from './take-actions.ts';

// A browser that knows only types which begin like one of these.
const knows = (...beginnings: string[]) => (type: string) => beginnings.some((beginning) => type.startsWith(beginning));

test('each browser gets the first format that it can record', () => {
  const everything = () => true;
  assert.equal(chooseFormat(false, everything)?.type, 'audio/webm;codecs=opus');
  assert.deepEqual(chooseFormat(true, everything), { type: 'video/webm;codecs=vp8,opus', extension: 'webm', hasPicture: true });
  assert.equal(chooseFormat(true, knows('video/mp4', 'audio/mp4'))?.type, 'video/mp4;codecs=avc1.42E01F,mp4a.40.2');
  assert.deepEqual(chooseFormat(false, knows('video/mp4', 'audio/mp4')), { type: 'audio/mp4', extension: 'm4a', hasPicture: false });
  // Other codecs than those that are named are better than no recording.
  assert.equal(chooseFormat(true, (type) => type === 'video/mp4')?.type, 'video/mp4');
  assert.equal(chooseFormat(true, (type) => type === 'video/webm')?.type, 'video/webm');
  assert.equal(chooseFormat(true, knows('audio/')), null);
});

test('the server takes every format that the page can choose', () => {
  const offered: string[] = [];
  for (const withCamera of [false, true]) {
    chooseFormat(withCamera, (type) => {
      offered.push(type);
      return false;
    });
  }
  assert.equal(offered.length, 7);
  for (const type of offered) {
    assert.ok(RECORDING_TYPES.includes(type.split(';')[0] ?? ''), type);
  }
});

test('the page knows the limits of the server, and the longest take stays far below them', () => {
  assert.deepEqual(LARGEST_RECORDING_BYTES, { sound: MAX_CLIP_BYTES, picture: MAX_CAMERA_UPLOAD_BYTES });
  const longestTakeBytes = ((VIDEO_BITS_PER_SECOND + 128_000) / 8) * (TAKE_LIMITS.longestMs / 1000);
  assert.ok(longestTakeBytes < 50_000_000);
  assert.equal(whyTooLarge(100_000_000, false), null);
  assert.match(whyTooLarge(100_000_001, false) ?? '', /100 MB.*was not sent.*Download/);
  assert.equal(whyTooLarge(300_000_000, true), null);
  assert.match(whyTooLarge(300_000_001, true) ?? '', /300 MB/);
});
