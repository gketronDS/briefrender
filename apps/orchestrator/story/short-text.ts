// Cuts text to the length limits of source.json and story.json, which count as JavaScript's
// `length` does: an emoji is two. (`clipped` in printable-text.ts counts characters.)
export function shortened(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  let kept = '';
  for (const character of text) {
    if (kept.length + character.length > maxLength - 1) {
      break;
    }
    kept += character;
  }
  return `${kept.trimEnd()}…`;
}
