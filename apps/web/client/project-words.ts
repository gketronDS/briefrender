// The sentences on a video's card.

function counted(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

// 46.4 seconds are '0:46'.
export function clockTime(seconds: number): string {
  const wholeSeconds = Math.round(seconds);
  const minutes = Math.floor(wholeSeconds / 60);
  return `${minutes}:${String(wholeSeconds % 60).padStart(2, '0')}`;
}

// Null when there is nothing to say about the length.
export function lengthLine(sceneCount: number | null, totalSeconds: number | null): string | null {
  const parts = [
    ...(totalSeconds === null ? [] : [clockTime(totalSeconds)]),
    ...(sceneCount === null ? [] : [counted(sceneCount, 'scene')]),
  ];
  return parts.length === 0 ? null : parts.join(' · ');
}

// `timeZone` is for the tests; a browser takes the one of its computer.
export function savedLine(changedAt: string | null, timeZone?: string): string {
  if (changedAt === null) {
    return 'Saved on this computer';
  }
  const format = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone });
  return `Saved on this computer · Last changed ${format.format(new Date(changedAt))}`;
}
