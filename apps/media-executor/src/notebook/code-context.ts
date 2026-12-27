// What a cell's code says about its output. A picture of a chart holds no text that can be read,
// but the code that drew it names its title and axes, and those names carry the units. The code
// is only read as text; it is never run.

// title("..."), set_xlabel('...'), suptitle("...") and the like, with a plain string as the
// first argument. An f-string is not taken: its value is not in the code.
const LABEL_CALL = /\b(?:set_)?(?:title|xlabel|ylabel|suptitle|supxlabel|supylabel)\(\s*(?:"([^"\n]*)"|'([^'\n]*)')/g;

export function chartLabels(code: string): string[] {
  const labels = new Set<string>();
  for (const line of code.split('\n')) {
    if (line.trimStart().startsWith('#')) {
      continue;
    }
    for (const match of line.matchAll(LABEL_CALL)) {
      const label = (match[1] ?? match[2] ?? '').trim();
      if (label !== '') {
        labels.add(label);
      }
    }
  }
  return [...labels];
}

// Code goes to the planning model as context, and notebooks often hold keys. A quoted value of 20
// or more characters with no space in it is not needed to understand the code.
const LONG_VALUE = /(["'])[^\s"']{20,}\1/g;

export function withoutLongValues(code: string): string {
  return code.replace(LONG_VALUE, '$1(long value left out)$1');
}
