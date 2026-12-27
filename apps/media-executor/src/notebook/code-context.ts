// What a cell's code says about its output. A picture of a chart holds no text that can be read,
// but the code that drew it names its title and axes, and those names carry the units. The code
// is only read as text; it is never run.

// title("..."), set_xlabel('...'), suptitle("...") and the like, with a plain string as the
// first argument. An f-string is not taken: its value is not in the code.
const LABEL_CALL = /\b(?:set_)?(?:title|xlabel|ylabel|suptitle|supxlabel|supylabel)\(\s*(?:"([^"\n]*)"|'([^'\n]*)')/g;
// A chart has a title and two axes; a figure of several charts has some more.
const MAX_LABELS = 6;
const MAX_LABEL_CHARACTERS = 200;

// Give it code that went through withoutLongValues: a label can be read out in the video.
export function chartLabels(code: string): string[] {
  const labels = new Set<string>();
  for (const line of code.split('\n')) {
    if (line.trimStart().startsWith('#')) {
      continue;
    }
    for (const match of line.matchAll(LABEL_CALL)) {
      const label = (match[1] ?? match[2] ?? '').trim().slice(0, MAX_LABEL_CHARACTERS);
      if (label !== '' && !label.includes(LEFT_OUT)) {
        labels.add(label);
      }
      if (labels.size === MAX_LABELS) {
        return [...labels];
      }
    }
  }
  return [...labels];
}

const LEFT_OUT = '(long value left out)';
// Code goes to the planning model as context, and notebooks often hold keys. A run of 20 or more
// signs without a space is not needed to understand the code when it is in quotes or has a digit
// in it. A long name such as `average_sales_by_region` stays.
const LONG_RUN = /[^\s"'`,;()[\]{}]{20,}/g;
// password = "…", {"api_key": "…"}: the value goes, however short it is.
const NAMED_SECRET = /((?:key|token|secret|password|passwd|pwd)\w{0,20}["']?\s{0,5}[=:]\s{0,5})(?:"[^"\n]*"|'[^'\n]*')/gi;
// A setting of the session: `%env NAME=value`.
const SESSION_SETTING = /^([ \t]{0,20}%(?:set_)?env[ \t]{1,5}\w{1,100}).*$/gm;

export function withoutLongValues(code: string): string {
  return code
    .replace(SESSION_SETTING, `$1 ${LEFT_OUT}`)
    .replace(NAMED_SECRET, `$1"${LEFT_OUT}"`)
    .replace(LONG_RUN, (run, offset: number, whole: string) => {
      const isBesideQuote = /["']/.test(`${whole.charAt(offset - 1)}${whole.charAt(offset + run.length)}`);
      return isBesideQuote || /\d/.test(run) ? LEFT_OUT : run;
    });
}
