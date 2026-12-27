import assert from 'node:assert/strict';
import { test } from 'node:test';
import { voiceMediaType } from './voice-media-type.ts';

const typeOf = (...parts: (string | number[])[]): string | null => (
  voiceMediaType(Buffer.concat(parts.map((part) => (typeof part === 'string' ? Buffer.from(part, 'latin1') : Buffer.from(part))))));

test('recognises the four kinds of sound that a video can use', () => {
  const size = [0, 0, 0, 32];
  for (const start of ['RIFF', 'RIFX', 'RF64', 'BW64']) {
    assert.equal(typeOf(start, size, 'WAVEfmt '), 'audio/wav', start);
  }
  assert.equal(typeOf('FORM', size, 'AIFFCOMM'), 'audio/aiff');
  assert.equal(typeOf('FORM', size, 'AIFCFVER'), 'audio/aiff');
  assert.equal(typeOf(size, 'ftypM4A '), 'audio/mp4');
  assert.equal(typeOf(size, 'moov'), 'audio/mp4');
  assert.equal(typeOf('ID3', [4, 0, 0]), 'audio/mpeg');
  assert.equal(typeOf([0xff, 0xfb, 0x90, 0xc4]), 'audio/mpeg');
  // Some programs begin an MP3 with silence of plain zeros.
  assert.equal(typeOf(new Array(500).fill(0), [0xff, 0xf3, 0x40, 0xc4]), 'audio/mpeg');
});

test('recognises the file with the times of the words', () => {
  assert.equal(typeOf('{\n  "format": "briefrender-voice-clip/1"'), 'application/json');
  assert.equal(typeOf(' \r\n\t{}'), 'application/json');
});

test('names nothing else', () => {
  const others = ['', '<!doctype html>', '[1]', 'RIFF\x10\0\0\0WEBPVP8 ', 'FORM\0\0\0\x10ILBM', 'OggS', 'fLaC', 'ID', '%PDF-1.7'];
  for (const start of others) {
    assert.equal(typeOf(start), null, JSON.stringify(start));
  }
  assert.equal(typeOf([0xff, 0xf1, 0x50, 0x80]), null, 'raw AAC');
  assert.equal(typeOf([0xff, 0xfe, 0x3c, 0x00]), null, 'a page in UTF-16');
  assert.equal(typeOf([0xff, 0xd8, 0xff, 0xe0]), null, 'a JPEG picture');
  assert.equal(typeOf(new Array(500).fill(0)), null, 'only zeros');
});
