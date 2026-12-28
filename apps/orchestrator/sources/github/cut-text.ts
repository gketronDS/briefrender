// The beginning of a text, at most `longest` long. A character such as an emoji is two units in
// JavaScript; it is kept whole or left out, because half of one is not text any more.
export function cutText(text: string, longest: number): string {
  const start = text.slice(0, longest);
  const endsInHalf = text.length > longest && /[\ud800-\udbff]$/.test(start);
  return endsInHalf ? start.slice(0, -1) : start;
}
