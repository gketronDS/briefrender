import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitPictureRect, slideBoxToFrame } from './picture-fit.ts';

test('fitPictureRect keeps a 16:9 picture full frame', () => {
  assert.deepStrictEqual(fitPictureRect(1920, 1080), { x: 0, y: 0, w: 1, h: 1 });
});

test('fitPictureRect centres a 4:3 picture with bands left and right', () => {
  assert.deepStrictEqual(fitPictureRect(1920, 1440), { x: 0.125, y: 0, w: 0.75, h: 1 });
});

test('fitPictureRect centres a wide picture with bands above and below', () => {
  assert.deepStrictEqual(fitPictureRect(1920, 600), { x: 0, y: 0.2222222222222222, w: 1, h: 0.5555555555555556 });
});

test('slideBoxToFrame maps a 4:3 slide box into the frame', () => {
  const mapped = slideBoxToFrame({ x: 0.5, y: 0.5, w: 0.2, h: 0.2 }, fitPictureRect(1920, 1440));
  assert.deepStrictEqual(mapped, { x: 0.5, y: 0.5, w: 0.15000000000000002, h: 0.2 });
});

// A box near the left side: on a 4:3 slide only x = 0.5 stays where it was, so this box
// shows whether the slide's left offset (0.125 of the frame) is added.
test('slideBoxToFrame shifts a box near the side of a 4:3 slide by the slide offset', () => {
  const mapped = slideBoxToFrame({ x: 0.1, y: 0.2, w: 0.2, h: 0.2 }, fitPictureRect(1920, 1440));
  assert.deepStrictEqual(mapped, { x: 0.2, y: 0.2, w: 0.15000000000000002, h: 0.2 });
});

test('slideBoxToFrame on a 16:9 picture returns the same numbers', () => {
  const chartsPaddedBox = { x: 0, y: 0.1, w: 0.8999999999999999, h: 0.88 };
  assert.deepStrictEqual(slideBoxToFrame(chartsPaddedBox, fitPictureRect(1920, 1080)), chartsPaddedBox);
});

test('fitPictureRect can keep a picture in the upper part of the frame', () => {
  // 16:9 in the upper 80 %: as tall as that part, and centred.
  const slideShaped = fitPictureRect(1920, 1080, 0.8);
  assert.equal(slideShaped.y, 0);
  assert.equal(slideShaped.h, 0.8);
  assert.ok(Math.abs(slideShaped.w - 0.8) < 1e-12);
  assert.ok(Math.abs(slideShaped.x - 0.1) < 1e-12);
  // A wide one still takes the full width, in the middle of that part.
  const wide = fitPictureRect(1920, 540, 0.8);
  assert.deepStrictEqual({ x: wide.x, w: wide.w, h: wide.h }, { x: 0, w: 1, h: 0.5 });
  assert.ok(Math.abs(wide.y - 0.15) < 1e-12);
});
