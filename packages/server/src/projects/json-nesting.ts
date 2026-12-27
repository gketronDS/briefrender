// JSON from a stranger can be nested thousands of levels deep, which makes Node itself fail when
// it is parsed by zod or written out again. Real decks and plans are far shallower than this.
export const MAX_NESTING = 200;

// Goes through the values one level at a time. A function that calls itself for each level would
// fail on exactly the input this is meant to refuse.
export function isNestedTooDeeply(json: unknown): boolean {
  let level = [json].filter(isContainer);
  for (let depth = 1; level.length > 0; depth += 1) {
    if (depth > MAX_NESTING) {
      return true;
    }
    level = level.flatMap((container) => Object.values(container).filter(isContainer));
  }
  return false;
}

function isContainer(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}
