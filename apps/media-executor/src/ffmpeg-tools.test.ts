import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { checkFfmpeg, DEFAULT_FFMPEG_TOOLS, tooOldRelease } from './ffmpeg-tools.ts';
import { writeFakeFfmpeg } from './testing/fake-ffmpeg.ts';
import { assertFfmpegInstalled } from './testing/markers.ts';

await assertFfmpegInstalled();

// The export body is never reached in these tests: only the checks run.
const UNUSED_BODY = 'exit 99';

test('checkFfmpeg reads the version and configuration', async () => {
  const result = await checkFfmpeg(DEFAULT_FFMPEG_TOOLS, 'libx264');
  assert.ok(result.status === 'ready', JSON.stringify(result));
  assert.match(result.build.version, /^\d+\.\d+/);
  assert.ok(result.build.configuration.includes('--enable-libx264'));
});

test('a missing ffmpeg is ffmpeg_missing', async () => {
  const result = await checkFfmpeg({ ffmpeg: '/nonexistent/ffmpeg', ffprobe: 'ffprobe' }, 'libx264');
  assert.deepStrictEqual(result, {
    status: 'failed',
    code: 'ffmpeg_missing',
    message: 'FFmpeg was not found; install it (for example: sudo apt-get install ffmpeg) or put ffmpeg on PATH. No video was written.',
  });
});

test('a missing ffprobe is ffprobe_missing', async () => {
  const result = await checkFfmpeg({ ffmpeg: 'ffmpeg', ffprobe: '/nonexistent/ffprobe' }, 'libx264');
  assert.deepStrictEqual(result, {
    status: 'failed',
    code: 'ffprobe_missing',
    message: 'ffprobe was not found; it comes with FFmpeg, so install FFmpeg or put ffprobe on PATH. No video was written.',
  });
});

test('an FFmpeg older than 6.1 is refused by name', async () => {
  for (const [version, shown] of [['5.1.6-0+deb12u1', '5.1'], ['n6.0.1', '6.0'], ['4.4.2-0ubuntu0.22.04.1', '4.4']]) {
    const fake = await writeFakeFfmpeg(UNUSED_BODY, `case "$*" in *-version*) echo 'ffmpeg version ${version} Copyright (c) the FFmpeg developers'; exit 0;; *) exec "$REAL" "$@";; esac`);
    try {
      const result = await checkFfmpeg({ ffmpeg: fake, ffprobe: 'ffprobe' }, 'libx264');
      assert.deepStrictEqual(result, {
        status: 'failed',
        code: 'ffmpeg_too_old',
        message: `The installed FFmpeg is version ${shown}, and this export needs 6.1 or later; install a newer FFmpeg. No video was written.`,
      });
    } finally {
      await rm(dirname(fake), { recursive: true, force: true });
    }
  }
});

test('versions from 6.1 on, and versions with no release number, are not called too old', () => {
  for (const version of ['6.1', '6.1.1-3ubuntu5', 'n7.1.1', '8.0', '10.0', 'N-121000-g1234abcd', '2025-01-15-git-4f3c9f2f03-full_build', 'unknown']) {
    assert.equal(tooOldRelease(version), null, version);
  }
});

test('an FFmpeg without the encoder is encoder_missing', async () => {
  const fake = await writeFakeFfmpeg(UNUSED_BODY, 'case "$*" in *-encoders*) echo " V....D libx265  fake list"; exit 0;; *) exec "$REAL" "$@";; esac');
  try {
    const result = await checkFfmpeg({ ffmpeg: fake, ffprobe: 'ffprobe' }, 'libx264');
    assert.deepStrictEqual(result, {
      status: 'failed',
      code: 'encoder_missing',
      message: 'The installed FFmpeg has no libx264 encoder, and no other encoder is used instead; install an FFmpeg build that includes libx264. No video was written.',
    });
  } finally {
    await rm(dirname(fake), { recursive: true, force: true });
  }
});

test('an FFmpeg without drawtext is filter_missing', async () => {
  const fake = await writeFakeFfmpeg(UNUSED_BODY, 'case "$*" in *-filters*) "$REAL" -hide_banner -filters | grep -v " drawtext "; exit 0;; *) exec "$REAL" "$@";; esac');
  try {
    const result = await checkFfmpeg({ ffmpeg: fake, ffprobe: 'ffprobe' }, 'libx264');
    assert.deepStrictEqual(result, {
      status: 'failed',
      code: 'filter_missing',
      message: 'The installed FFmpeg lacks the filters drawtext that this export needs; install a full FFmpeg build (6.1 or later). No video was written.',
    });
  } finally {
    await rm(dirname(fake), { recursive: true, force: true });
  }
});
