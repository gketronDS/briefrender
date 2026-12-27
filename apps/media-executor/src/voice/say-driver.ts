// The say driver: the `say` program of macOS, free and offline. The narration is untrusted
// text, so it goes through a file and never onto the command line.
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lastErrorLine } from '../ffmpeg-tools.ts';
import { makeJobSubfolder } from '../job-files.ts';
import { runNativeProgram } from '../native-program.ts';
import { generatedClipName } from './generated-clips.ts';
import { refused } from './voice-driver.ts';
import type { VoiceClipResult, VoiceDriver, VoiceRequest } from './voice-driver.ts';
import { sayFailed, sayMissing, voiceFolderOutside, voiceNameInvalid } from './voice-issues.ts';
import type { VoiceIssue } from './voice-issues.ts';

// Letters of any language (Amélie), and marks, since a Mac may write é as e and an accent. The
// name must start with a letter or digit: `say` would read a leading dash as an option.
const VOICE_NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ()_-]{0,63}$/u;
// Writing to a file is faster than speaking aloud, and a clip may last 120 s at most.
const SAY_TIMEOUT_MS = 180_000;

// `say` obeys commands written as [[...]] inside the text (a pause, another rate). Parting each
// pair of brackets leaves them as plain text.
function withoutSpeechCommands(narration: string): string {
  return narration.replace(/\[(?=\[)/g, '[ ');
}

async function fileHasContent(path: string): Promise<boolean> {
  try {
    return (await stat(path)).size > 0;
  } catch {
    return false;
  }
}

async function speak(request: VoiceRequest, voice: string | null, program: string): Promise<VoiceClipResult> {
  const folder = await makeJobSubfolder(request.realJobFolder, ['voice', 'say']);
  if (folder === 'outside') {
    return refused(voiceFolderOutside());
  }
  // `say` chooses the file format from the extension, so the temporary name keeps .aiff.
  const partialPath = join(folder.path, `.${request.sceneId}.${randomBytes(6).toString('hex')}.aiff`);
  const workDir = await mkdtemp(join(tmpdir(), 'briefrender-voice-'));
  try {
    const textPath = join(workDir, 'narration.txt');
    await writeFile(textPath, withoutSpeechCommands(request.narration));
    const voiceArgs = voice === null ? [] : ['-v', voice];
    const run = await runNativeProgram(program, [...voiceArgs, '-f', textPath, '-o', partialPath], { timeoutMs: SAY_TIMEOUT_MS });
    if (run.outcome === 'missing') {
      return refused(sayMissing());
    }
    if (run.outcome !== 'finished') {
      const reason = run.outcome === 'exited' ? lastErrorLine(run.stderr) : run.outcome;
      return refused(sayFailed(request.sceneId, reason));
    }
    if (!(await fileHasContent(partialPath))) {
      return refused(sayFailed(request.sceneId, 'it wrote no audio file'));
    }
    const fileName = generatedClipName(request.sceneId, await readFile(partialPath), '.aiff');
    await rename(partialPath, join(folder.path, fileName));
    return { status: 'ready', file: `voice/say/${fileName}` };
  } finally {
    await rm(partialPath, { force: true });
    await rm(workDir, { recursive: true, force: true });
  }
}

// `voice` null is the voice chosen in the Mac's settings. `program` is replaced only by tests.
export function sayDriver(voice: string | null, program = 'say'): { driver: VoiceDriver } | { issue: VoiceIssue } {
  if (voice !== null && !VOICE_NAME.test(voice)) {
    return { issue: voiceNameInvalid(voice) };
  }
  return { driver: { name: 'say', voice, findsExistingFile: false, produce: (request) => speak(request, voice, program) } };
}
