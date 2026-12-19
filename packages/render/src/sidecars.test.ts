import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sampleRenderManifest } from '../../contracts/src/testing/sample-render-manifest.ts';
import { formatVttTime, frameToMilliseconds, toSrt, toWebVtt } from './sidecars.ts';

test('toWebVtt of the sample manifest is exactly this text', () => {
  const expected =
    'WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.500\nRevenue: 100% up\n\n2\n00:00:01.500 --> 00:00:02.000\nLine one\n"quoted" {braces}\n';
  assert.equal(toWebVtt(sampleRenderManifest()), expected);
});

test('toSrt of the sample manifest is exactly this text', () => {
  const expected = '1\n00:00:00,000 --> 00:00:01,500\nRevenue: 100% up\n\n2\n00:00:01,500 --> 00:00:02,000\nLine one\n"quoted" {braces}\n';
  assert.equal(toSrt(sampleRenderManifest()), expected);
});

test('VTT escapes markup', () => {
  const manifest = sampleRenderManifest();
  const firstCue = manifest.captions.cues[0];
  assert.ok(firstCue !== undefined);
  firstCue.lines = [{ text: 'a < b & c --> d', width_em: 1 }];
  assert.ok(toWebVtt(manifest).includes('\na &lt; b &amp; c --&gt; d\n'));
  assert.ok(toSrt(manifest).includes('\na < b & c --> d\n'));
});

test('no cues gives a bare WEBVTT header and an empty SRT', () => {
  const manifest = sampleRenderManifest();
  manifest.captions.cues = [];
  assert.equal(toWebVtt(manifest), 'WEBVTT\n');
  assert.equal(toSrt(manifest), '');
});

test('times are formatted and rounded to milliseconds', () => {
  assert.equal(formatVttTime(3_723_004), '01:02:03.004');
  assert.equal(frameToMilliseconds(1), 33);
  // 2 frames are 66.67 ms: rounded, not cut down, so 67 (floor would give 66).
  assert.equal(frameToMilliseconds(2), 67);
});
