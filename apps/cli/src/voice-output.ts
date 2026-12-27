// What every driver of the voice command prints.
import { join } from 'node:path';
import { VOICE_FILE } from '../../media-executor/src/voice/voice-file.ts';
import type { VoiceEntry } from '../../media-executor/src/voice/voice-file.ts';
import { damageWarning } from '../../media-executor/src/voice/voice-issues.ts';
import type { VoiceIssue } from '../../media-executor/src/voice/voice-issues.ts';
import type { CliIo } from './cli.ts';

export function printVoiceRefusal(io: CliIo, issues: VoiceIssue[]): void {
  io.stderr.write(`Cannot make the voice track: ${issues.length} problem(s) found. ${VOICE_FILE} was not written.\n`);
  for (const issue of issues) {
    io.stderr.write(`  ${issue.message}\n`);
  }
}

export function printVoiceTrack(io: CliIo, folder: string, driver: string, track: { entries: VoiceEntry[]; madeCount: number; keptCount: number }): void {
  for (const entry of track.entries.filter((candidate) => candidate.maybe_damaged === true)) {
    io.stderr.write(`${damageWarning(entry.scene_id, entry.file)}\n`);
  }
  const totalMs = track.entries.reduce((sum, entry) => sum + entry.duration_ms, 0);
  const counts = `${track.entries.length} scenes with narration, ${track.madeCount} made, ${track.keptCount} unchanged`;
  io.stdout.write(`Voice (${driver}): ${counts}, ${(totalMs / 1000).toFixed(2)} s of audio\n`);
  io.stdout.write(`Wrote ${join(folder, VOICE_FILE)}\n`);
}
