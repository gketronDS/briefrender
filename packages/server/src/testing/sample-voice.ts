// The text of a voice.json as the voice command writes it, and a voice with real files.
import assert from 'node:assert/strict';
import type { LocalFile } from '../projects/deck-files.ts';
import { prepareVoice } from '../projects/prepare-voice.ts';
import type { PreparedVoice } from '../projects/prepare-voice.ts';
import { writeLocalFile } from './sample-project.ts';

type Json = Record<string, unknown>;

export function voiceEntry(sceneId: string, sound: LocalFile, changes: Json = {}): Json {
  return {
    scene_id: sceneId, file: sound.path, sha256: sound.sha256, duration_ms: 1500, driver: 'files', voice: null,
    narration_sha256: 'e'.repeat(64), ...changes,
  };
}

export function voiceJsonText(entries: Json[]): string {
  return JSON.stringify({ format: 'briefrender-voice/1', scenes: entries }, null, 2) + '\n';
}

// Paid sound of this speaker for scene s1, with its word times.
export async function sampleVoice(folder: string, speaker: string): Promise<PreparedVoice> {
  const sound = await writeLocalFile(folder, `voice/elevenlabs/s1-${speaker}.mp3`, `sound of ${speaker}`, 'audio/mpeg');
  const times = await writeLocalFile(folder, `voice/elevenlabs/s1-${speaker}.json`, `{"words": "${speaker}"}`, 'application/json');
  const entry = voiceEntry('s1', sound, { driver: 'elevenlabs', voice: speaker, timing_file: times.path });
  const result = prepareVoice({ voiceText: voiceJsonText([entry]), files: [sound, times] });
  assert.ok(result.status === 'ready', JSON.stringify(result));
  return result.prepared;
}
