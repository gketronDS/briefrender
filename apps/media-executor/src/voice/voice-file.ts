// voice.json: which audio file speaks each scene, and what it was made from. The voice command
// writes it and the render command reads it. Between the two, anyone may have edited it, the
// plan or the audio, so every entry is checked again before it is used.
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { MAX_SCENES } from '../../../../packages/render/src/render-issues.ts';
import * as issues from './voice-issues.ts';
import type { VoiceIssue } from './voice-issues.ts';

export const VOICE_FILE = 'voice.json';
const VOICE_FILE_FORMAT = 'briefrender-voice/1';

// 60 entries take about 25 KB.
const MAX_VOICE_FILE_BYTES = 1_000_000;

const hexSha256 = z.string().regex(/^[0-9a-f]{64}$/);

const VoiceEntrySchema = z.object({
  scene_id: z.string(),
  // Relative to the job folder, with '/' separators.
  file: z.string(),
  sha256: hexSha256,
  // Its upper limit is checked apart, so a clip that is too long is refused by name.
  duration_ms: z.number().int().min(1),
  driver: z.enum(['say', 'files', 'silence']),
  voice: z.string().max(64).nullable(),
  // Of the narration text exactly as it stands in plan.json.
  narration_sha256: hexSha256,
});

const VoiceFileSchema = z.object({
  format: z.literal(VOICE_FILE_FORMAT),
  scenes: z.array(VoiceEntrySchema).max(MAX_SCENES),
});

export type VoiceEntry = z.output<typeof VoiceEntrySchema>;

export function voiceFileText(entries: VoiceEntry[]): string {
  return JSON.stringify({ format: VOICE_FILE_FORMAT, scenes: entries }, null, 2) + '\n';
}

function errorCode(error: unknown): string | null {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : null;
}

// The text of voice.json, or null when there is none.
async function readVoiceText(path: string): Promise<{ text: string | null } | { issue: VoiceIssue }> {
  try {
    const found = await stat(path);
    if (!found.isFile() || found.size > MAX_VOICE_FILE_BYTES) {
      return { issue: issues.voiceFileInvalid('it is not a file of at most 1 MB') };
    }
    return { text: await readFile(path, 'utf8') };
  } catch (error) {
    const code = errorCode(error);
    if (code === null) throw error;
    return code === 'ENOENT' ? { text: null } : { issue: issues.voiceFileInvalid(code) };
  }
}

function parseVoiceText(text: string): { entries: VoiceEntry[] } | { issue: VoiceIssue } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // NaN and Infinity end here too: JSON has no such numbers.
    return { issue: issues.voiceFileInvalid('not valid JSON') };
  }
  const parsed = VoiceFileSchema.safeParse(raw);
  if (!parsed.success) {
    const problem = parsed.error.issues[0];
    const where = problem?.path.join('.') ?? '';
    return { issue: issues.voiceFileInvalid(`${where === '' ? '(top level)' : where}: ${problem?.message ?? 'invalid'}`) };
  }
  const entries = parsed.data.scenes;
  const sceneIds = new Set(entries.map((entry) => entry.scene_id));
  if (sceneIds.size !== entries.length) {
    return { issue: issues.voiceFileInvalid('a scene is listed twice') };
  }
  return { entries };
}

// Null when there is no voice.json.
export async function readVoiceEntries(jobFolder: string): Promise<{ entries: VoiceEntry[] } | { issue: VoiceIssue } | null> {
  const read = await readVoiceText(join(jobFolder, VOICE_FILE));
  if ('issue' in read) {
    return read;
  }
  return read.text === null ? null : parseVoiceText(read.text);
}
