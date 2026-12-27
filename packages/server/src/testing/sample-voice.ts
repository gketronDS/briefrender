// The text of a voice.json as the voice command writes it, and files for it.
import type { LocalFile } from '../projects/deck-files.ts';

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
