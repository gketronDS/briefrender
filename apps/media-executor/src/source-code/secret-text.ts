// Finds keys and passwords in picked lines of code. It knows common forms only, so it is a net
// under the person who picks the lines, not a replacement for looking at them.

interface SecretRule {
  name: string;
  finds(line: string): boolean;
}

function matches(pattern: RegExp): (line: string) => boolean {
  return (line) => pattern.test(line);
}

// Every pattern is a plain run of characters with no nested repeats, so a long line stays cheap.
const KNOWN_KEY =
  /\b(sk-[\w-]{16,}|[sr]k_(live|test)_\w{10,}|gh[opsur]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|(AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{30,}|xox[a-z]-[\w-]{10,}|npm_\w{30,}|whsec_\w{16,}|hf_\w{20,}|SG\.[\w-]{16,}|eyJ[\w-]{10,}\.[\w-]{10,})/;
// `pass` only as a word of its own ('pass', 'DB_PASS'), not in 'passed' or 'bypass'.
const PASSWORD_NAME = String.raw`password|passwd|pwd|passphrase|(?<![a-z])pass(?![a-z])`;
const KEY_NAME = String.raw`secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?`;
const SECRET_NAME = String.raw`(?:(${PASSWORD_NAME})|${KEY_NAME})`;
// The name, up to 60 characters with no quote in them, and a value in quotes. What stands
// between the two decides whether they belong together (see hasQuotedSecret).
const QUOTED_VALUE = new RegExp(String.raw`${SECRET_NAME}(\w{0,30}["'\x60]?[^"'\x60]{0,60})(["'\x60])([^"'\x60\s]{6,})\3`, 'gi');
// A type (': string ='), an arrow ('=>'), a comparison, a fallback ('?? "…"'), an argument ('("DB_PASSWORD", "…").
const JOINS_NAME_AND_VALUE = /(?:[=:]|=>)\s*$|\?\?\s*$|\|\|\s*$|,\s*$/;
// 'tokenType', 'secretName': says something about the secret, and is not one.
const ABOUT_A_SECRET = /^_?(type|kind|name|path|file|url|uri|field|header|label|id)s?\b/i;
// '" name=' in `type="password" name="…"`: the value belongs to another name.
const NEXT_ATTRIBUTE = /^["'\x60]\s+\w/;
// '", label: ' in `{ name: "password", label: "…" }`: the same in an object.
const NEXT_PROPERTY = /,.*[=:]>?\s*$/;
// `isOk ? "pass" : "failure"`
const AFTER_QUESTION_MARK = /[^?]\?\s*["'\x60]$/;
// What fetch takes as `credentials`.
const FETCH_CREDENTIALS = 'same-origin';
const SET_CALL = /\bset_?\w{0,30}\($/i;
// DB_PASSWORD=hunter22 and db_password: hunter22 # note, as in a settings file.
const BARE_VALUE = new RegExp(String.raw`^\s*(?:export\s+|-\s+)?["']?\w*${SECRET_NAME}\w*["']?\s*[:=]\s*([^\s"'\x60]{6,})\s*,?(?:\s+#.*)?$`, 'i');
const SETTINGS_NAME = /^\s*(?:export\s+)?[A-Z][A-Z0-9_]*=/;
// --password=hunter22, ?api_key=…, Server=db;Password=…; and <password>…</password>
const INLINE_VALUE = new RegExp(String.raw`(?:(?:--|[?&;])[\w-]{0,30}${SECRET_NAME}=|<[\w:-]{0,30}${SECRET_NAME}>)([^\s"'\x60;&<>]{6,})`, 'gi');
// A run that could be a key: long, in letters and several digits. In quotes it is suspicious
// sooner, because names and paths outside quotes are often long.
const LONG_RUN = /(["'\x60])[A-Za-z0-9+/_=-]{20,}\1|[A-Za-z0-9+/_=-]{32,}/g;

// A value that is worked out when the program runs is not a secret in itself.
function isTemplate(value: string): boolean {
  return value.includes('${') || value.includes('{{');
}

function hasQuotedSecret(line: string): boolean {
  return [...line.matchAll(QUOTED_VALUE)].some((match) => {
    const [found = '', passwordName, between = '', , value = ''] = match;
    if (value === FETCH_CREDENTIALS || AFTER_QUESTION_MARK.test(line.slice(0, match.index))) {
      return false;
    }
    const isSetCall = SET_CALL.test(line.slice(0, match.index + found.length - value.length - 2));
    if (isTemplate(value) || ABOUT_A_SECRET.test(between) || NEXT_ATTRIBUTE.test(between) || NEXT_PROPERTY.test(between) || !(JOINS_NAME_AND_VALUE.test(between) || isSetCall)) {
      return false;
    }
    // In a list, as in `pick(user, "password", "user_name")`, most values are names.
    if (/,\s*$/.test(between)) {
      return /\d/.test(value);
    }
    // A plain word can be a password, but `credentials: "include"` holds no key.
    return passwordName !== undefined || /[^a-z]/i.test(value);
  });
}

// In a value without quotes, any sign of code (a call, a type, a property, another name) means
// that it is worked out when the program runs.
function looksLikeCode(value: string): boolean {
  return /^\$|[()[\]{}<>;|]/.test(value) || /^[a-z_]\w*(\.\w+)*!?,?$/i.test(value) && !/\d/.test(value);
}

function hasBareSecret(line: string): boolean {
  const [, passwordName, value] = BARE_VALUE.exec(line) ?? [];
  // `max_tokens: 100000` is a limit.
  const isPlainNumber = passwordName === undefined && /^[\d_]+,?$/.test(value ?? '');
  if (value === undefined || isPlainNumber) {
    return false;
  }
  // DB_PASSWORD=swordfish is a setting, where a plain word is the value itself.
  return !looksLikeCode(value) || (SETTINGS_NAME.test(line) && /^\w+$/.test(value));
}

function hasInlineSecret(line: string): boolean {
  return [...line.matchAll(INLINE_VALUE)].some((match) => !looksLikeCode(match[3] ?? ''));
}

const UUID = /^["'\x60]?[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}["'\x60]?$/i;

function hasLongKey(line: string): boolean {
  return [...line.matchAll(LONG_RUN)].some(([run]) => !UUID.test(run) && /[A-Za-z]/.test(run) && (run.match(/[0-9]/g)?.length ?? 0) >= 4);
}

const RULES: readonly SecretRule[] = [
  { name: 'a private key', finds: matches(/-----BEGIN [A-Z ]*PRIVATE KEY/) },
  { name: 'a key or token', finds: matches(KNOWN_KEY) },
  { name: 'a token after "Bearer"', finds: matches(/\bBearer\s+[\w.~+/-]{12,}/i) },
  { name: 'a password after "Basic"', finds: matches(/\bBasic\s+(?=[A-Za-z+\/]{0,80}[0-9=])[A-Za-z0-9+\/=]{12,}/) },
  { name: 'a password in an address', finds: matches(/:\/\/[^\s/:@"'`]*:[^\s/@"'`${]{3,}@/) },
  { name: 'a value for a password, key or token', finds: (line) => hasQuotedSecret(line) || hasBareSecret(line) || hasInlineSecret(line) },
  { name: 'a long value that may be a key', finds: hasLongKey },
];

export interface SecretFinding {
  // Counted from 1 within `lines`.
  line: number;
  // What it looks like. Never the text itself, which would then be on the screen and in logs.
  name: string;
}

// At most one finding for each line.
export function findSecrets(lines: readonly string[]): SecretFinding[] {
  return lines.flatMap((line, index) => {
    const rule = RULES.find((one) => one.finds(line));
    return rule === undefined ? [] : [{ line: index + 1, name: rule.name }];
  });
}
