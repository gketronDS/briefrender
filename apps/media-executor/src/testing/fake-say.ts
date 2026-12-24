// A stand-in for the macOS `say` program: a shell script that records its argument list and
// the text it was given, and writes a prepared AIFF file where it was asked to.
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runTestFfmpeg } from './audio.ts';

export interface FakeSay {
  program: string;
  // One argument list per run.
  recordedRuns(): Promise<string[][]>;
  spokenText(): Promise<string>;
}

// `body` replaces the script's normal ending, for a program that fails.
export async function writeFakeSay(folder: string, body = 'cp "$HERE/speech.aiff" "$out"'): Promise<FakeSay> {
  await mkdir(folder, { recursive: true });
  await runTestFfmpeg(['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.25:sample_rate=22050', `file:${join(folder, 'speech.aiff')}`]);
  const program = join(folder, 'say');
  const script = [
    '#!/bin/sh',
    `HERE='${folder}'`,
    `printf '%s\\n' "$@" END >> "$HERE/arguments.txt"`,
    'out=; text=',
    'while [ $# -gt 0 ]; do',
    '  case "$1" in -o) out="$2" ;; -f) text="$2" ;; esac',
    '  shift 2',
    'done',
    'cat "$text" > "$HERE/spoken.txt"',
    body,
    '',
  ].join('\n');
  await writeFile(program, script);
  await chmod(program, 0o755);
  return {
    program,
    recordedRuns: async () => {
      const recorded = await readFile(join(folder, 'arguments.txt'), 'utf8').catch(() => '');
      return recorded.split('END\n').filter((run) => run !== '').map((run) => run.split('\n').slice(0, -1));
    },
    spokenText: () => readFile(join(folder, 'spoken.txt'), 'utf8'),
  };
}
