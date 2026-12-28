// The sentences of "Download your video". Nothing here needs the browser.
import type { AudioView, NextVideo, VideoFileView } from '../script-types.ts';
import { clockText } from './scene-times.ts';

export function fileSummary({ height, hasCaptions }: Pick<VideoFileView, 'height' | 'hasCaptions'>): string {
  return `MP4 · ${height}p · ${hasCaptions ? 'Captions included' : 'No captions in the picture'}`;
}

function sizeText(bytes: number): string {
  const megabytes = bytes / 1_000_000;
  return megabytes < 0.1 ? 'less than 0.1 MB' : `${megabytes.toFixed(1)} MB`;
}

export function fileDetails({ seconds, bytes, hasSound }: Pick<VideoFileView, 'seconds' | 'bytes' | 'hasSound'>): string {
  // Rounded, as the length beside the player is.
  return `${clockText(Math.round(seconds))} · ${sizeText(bytes)} · ${hasSound ? 'With sound' : 'No sound'}`;
}

// `audio`: the state of every scene's audio, because silence made to try the timing counts as sound.
export function contentsSentence(next: NextVideo, audio: AudioView['state'][]): string {
  if (next.state === 'refused') {
    return 'The video cannot be made as it is now:';
  }
  if (next.state === 'only_without_sound') {
    return 'Some audio is missing or does not fit the words, so the video can only be made without any sound now. To get it with sound, use “Make voice” or “Remake voice” under “Narration” first, or record the scenes with “Teleprompter” there.';
  }
  const start = 'An MP4 in 1080p with the captions in the picture, as the player shows it';
  if (!next.hasSound) {
    return `${start}. It has no sound, because there is no audio yet: “Make voice” and “Teleprompter”, to record your own, are under “Narration”.`;
  }
  const isSilence = audio.includes('silent') && audio.every((state) => state === 'silent' || state === 'no_words');
  return isSilence ? `${start}. Its sound is silence: nobody speaks in it.` : `${start}, and with its sound.`;
}

// Null when the file is the video on the page.
export function outdatedSentence(file: Pick<VideoFileView, 'isCurrent' | 'hasSound'>, next: NextVideo): string | null {
  if (file.isCurrent) {
    return null;
  }
  const start = 'This file is older than what is on the page';
  const isOnlySoundNew = !file.hasSound && next.state === 'ready' && next.hasSound;
  return isOnlySoundNew ? `${start}: it has no sound, and the video has audio now.` : `${start}: the words, the slides, the audio or your face in it changed after it was made.`;
}

export function prepareLabel(next: NextVideo, hasFile: boolean): string {
  const start = hasFile ? 'Prepare it again' : 'Prepare MP4 download';
  return next.state === 'only_without_sound' ? `${start}, without sound` : start;
}
