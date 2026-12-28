// What a cell's code says about its output. A picture of a chart holds no text that can be read,
// but the code that drew it names its title and axes, and those names carry the units. The code
// is only read as text; it is never run.

// title("..."), set_xlabel('...'), suptitle("...") and the like, with a plain string as the
// first argument. An f-string, or a string that the code still changes, is not taken: what the
// chart shows is then not in the code.
const LABEL_CALL = /\b(?:set_)?(?:title|xlabel|ylabel|suptitle|supxlabel|supylabel)\(\s*(?:"([^"\n]*)"|'([^'\n]*)')\s{0,20}[,)]/g;
// A chart has a title and two axes; a figure of several charts has some more.
const MAX_LABELS = 6;
const MAX_LABEL_CHARACTERS = 200;
const MAX_LINE_CHARACTERS = 2_000;

// Give it code that went through withoutLongValues: a label can be read out in the video.
export function chartLabels(code: string): string[] {
  const labels = new Set<string>();
  for (const line of code.split('\n')) {
    for (const match of line.slice(0, MAX_LINE_CHARACTERS).matchAll(LABEL_CALL)) {
      if (isInComment(line, match.index)) {
        break;
      }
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

// A '#' that is not inside a string starts a comment.
function isInComment(line: string, index: number): boolean {
  return line.slice(0, index).replace(/"[^"]*"|'[^']*'/g, '').includes('#');
}

const LEFT_OUT = '(long value left out)';
// Code goes to the planning model as context, and notebooks often hold keys. A run of 20 or more
// signs without a space is not needed to understand the code when it is in quotes or has a digit
// in it. A long name such as `average_sales_by_region` stays.
const LONG_RUN = /[^\s"'`,;()[\]{}]{20,}/g;
// Any way to write a string in Python.
const STRING = String.raw`[rbfu]{0,2}(?:"""[^"]*"""|'''[^']*'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')`;
// password = "…", {"api_key": "…"}: the value goes, however short it is.
const SECRET_NAME = String.raw`(?:key|token|secret|password|passwd|pwd)\w{0,20}`;
const NAMED_SECRET = new RegExp(String.raw`(${SECRET_NAME}["']?\]?\s{0,5}(?::[\w.| \[\],]{1,60}=|[=:])\s{0,5}\(?\s{0,5})${STRING}`, 'gi');
// os.environ.setdefault("API_KEY", "…")
const SECRET_IN_CALL = new RegExp(String.raw`((?:setdefault|putenv|setenv|getenv|get|set_key)\(\s{0,5}["']\w{0,60}${SECRET_NAME}["']\s{0,5},\s{0,5})${STRING}`, 'gi');
// A setting of the session: `%env NAME=value`.
const SESSION_SETTING = /^([ \t]{0,20}%(?:set_)?env[ \t]{1,5}\w{1,100}).*$/gm;

export function withoutLongValues(code: string): string {
  return code
    .replace(SESSION_SETTING, `$1 ${LEFT_OUT}`)
    .replace(NAMED_SECRET, `$1"${LEFT_OUT}"`)
    .replace(SECRET_IN_CALL, `$1"${LEFT_OUT}"`)
    .replace(LONG_RUN, (run, offset: number, whole: string) => {
      const isBesideQuote = /["']/.test(`${whole.charAt(offset - 1)}${whole.charAt(offset + run.length)}`);
      return isBesideQuote || /\d/.test(run) ? LEFT_OUT : run;
    });
}
