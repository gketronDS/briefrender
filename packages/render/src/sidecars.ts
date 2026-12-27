// The caption sidecar files, written from the manifest's cues: WebVTT (for players and the
// web page) and SRT (a download for editing tools). Both use the same cue times and line breaks.
import type { Cue, RenderManifest } from '../../contracts/src/render-manifest.ts';
import { FPS } from './frame-time.ts';

export function frameToMilliseconds(frame: number): number {
  return Math.round((frame * 1000) / FPS);
}

function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

// 'HH:MM:SS' and the milliseconds, joined by the format's own separator.
function formatTime(ms: number, separator: '.' | ','): string {
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  const millis = String(ms % 1000).padStart(3, '0');
  return `${twoDigits(hours)}:${twoDigits(minutes)}:${twoDigits(seconds)}${separator}${millis}`;
}

export function formatVttTime(ms: number): string {
  return formatTime(ms, '.');
}

export function formatSrtTime(ms: number): string {
  return formatTime(ms, ',');
}

// In WebVTT, '<' starts a tag and '&' an entity, and '-->' would end the timing line;
// escaping '&', '<' and '>' keeps the narration plain text. '&' goes first so the other
// entities are not escaped twice.
function escapeVttText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function cueBlock(cue: Cue, formatTimeOf: (ms: number) => string, formatLine: (text: string) => string): string {
  const start = formatTimeOf(frameToMilliseconds(cue.start_frame));
  const end = formatTimeOf(frameToMilliseconds(cue.end_frame));
  const lines = cue.lines.map((line) => formatLine(line.text));
  return [String(cue.index), `${start} --> ${end}`, ...lines].join('\n') + '\n';
}

// 'WEBVTT', a blank line, then one block per cue with a blank line between blocks.
export function toWebVtt(manifest: RenderManifest): string {
  const blocks = manifest.captions.cues.map((cue) => cueBlock(cue, formatVttTime, escapeVttText));
  if (blocks.length === 0) {
    return 'WEBVTT\n';
  }
  return 'WEBVTT\n\n' + blocks.join('\n');
}

// SRT has no markup and no escapes, but a simple reader takes any line holding '-->' for a
// timing line. So an arrow in the text (two or more hyphens and '>') is written as '->';
// one pattern catches '--->' too, which a plain replace of '-->' would turn back into '-->'.
function srtText(text: string): string {
  return text.replace(/-{2,}>/g, '->');
}

// Text is otherwise written as it is. No cues gives an empty file.
export function toSrt(manifest: RenderManifest): string {
  const blocks = manifest.captions.cues.map((cue) => cueBlock(cue, formatSrtTime, srtText));
  return blocks.join('\n');
}
