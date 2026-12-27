// Stand-in `ffmpeg` programs for failure tests: small shell scripts that pass the tool checks
// on to the real FFmpeg and misbehave in the one way a test needs.
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runNativeProgram } from '../native-program.ts';

async function realProgramPath(name: 'ffmpeg' | 'ffprobe'): Promise<string> {
  const run = await runNativeProgram('sh', ['-c', `command -v ${name}`], { timeoutMs: 30_000 });
  if (run.outcome !== 'finished' || run.stdout.trim() === '') {
    throw new Error('These tests need FFmpeg 6.1 or later (ffmpeg and ffprobe on PATH); install it, for example with: sudo apt-get install ffmpeg');
  }
  return run.stdout.trim();
}

// `checks` runs for -version, -encoders and -filters; `body` runs for the export itself.
// In the body, $last is the output argument without its 'file:' prefix.
export async function writeFakeFfmpeg(body: string, checks = 'exec "$REAL" "$@"'): Promise<string> {
  const real = await realProgramPath('ffmpeg');
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-fake-ffmpeg-'));
  const path = join(folder, 'ffmpeg');
  const script = [
    '#!/bin/sh',
    `REAL='${real}'`,
    'case "$*" in',
    `  *-version*|*-encoders*|*-filters*) ${checks} ;;`,
    'esac',
    'for last; do :; done',
    'last="${last#file:}"',
    body,
    '',
  ].join('\n');
  await writeFile(path, script);
  await chmod(path, 0o755);
  return path;
}

// A stand-in `ffprobe`: `body` runs when a file is measured, `version` for -version. In both,
// $REAL is the real ffprobe.
export async function writeFakeFfprobe(body: string, version = 'exec "$REAL" "$@"'): Promise<string> {
  const real = await realProgramPath('ffprobe');
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-fake-ffprobe-'));
  const path = join(folder, 'ffprobe');
  await writeFile(path, `#!/bin/sh\nREAL='${real}'\nif [ "$1" = "-version" ]; then\n${version}\nfi\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}
