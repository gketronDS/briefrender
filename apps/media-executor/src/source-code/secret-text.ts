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
  /\b(sk-[\w-]{16,}|[sr]k_(live|test)_\w{10,}|gh[opsur]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|(AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{30,}|xox[a-z]-[\w-]{10,}|npm_\w{30,}|hf_\w{20,}|SG\.[\w-]{16,}|eyJ[\w-]{10,}\.[\w-]{10,})/;
const SECRET_NAME = String.raw`(password|passwd|pwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)`;
// password: "hunter22", 'apiKey' = `...`, client_secret="...".
const QUOTED_VALUE = new RegExp(String.raw`${SECRET_NAME}\w*["'\]]*\s*(?::=|[:=]|=>)\s*(["'\x60])([^"'\x60]{6,})\2`, 'gi');
// DB_PASSWORD=hunter22 and db_password: hunter22, as in a settings file.
const BARE_VALUE = new RegExp(String.raw`^\s*(?:export\s+|-\s+)?["']?\w*${SECRET_NAME}\w*["']?\s*[:=]\s*([^\s"'\x60]{6,})\s*,?$`, 'i');
// A run that could be a key: long, in letters and several digits. In quotes it is suspicious
// sooner, because names and paths outside quotes are often long.
const LONG_RUN = /(["'\x60])[A-Za-z0-9+/_=-]{20,}\1|[A-Za-z0-9+/_=-]{32,}/g;

// A value that is worked out when the program runs is not a secret in itself. In a bare value,
// any sign of code (a call, a type, a property) counts as that.
function isTemplate(value: string): boolean {
  return value.includes('${') || value.includes('{{');
}

function hasQuotedSecret(line: string): boolean {
  return [...line.matchAll(QUOTED_VALUE)].some((match) => !isTemplate(match[3] ?? ''));
}

function hasBareSecret(line: string): boolean {
  const value = BARE_VALUE.exec(line)?.[2];
  const looksLikeCode = value === undefined || /[()[\]{}$<>;|]|^\w+(\.\w+)+,?$|^(string|number|boolean|undefined|unknown|process|import)\b/.test(value);
  return !looksLikeCode;
}

function hasLongKey(line: string): boolean {
  return [...line.matchAll(LONG_RUN)].some(([run]) => /[A-Za-z]/.test(run) && (run.match(/[0-9]/g)?.length ?? 0) >= 4);
}

const RULES: readonly SecretRule[] = [
  { name: 'a private key', finds: matches(/-----BEGIN [A-Z ]*PRIVATE KEY/) },
  { name: 'a key or token', finds: matches(KNOWN_KEY) },
  { name: 'a token after "Bearer"', finds: matches(/\bBearer\s+[\w.~+/-]{12,}/i) },
  { name: 'a password in an address', finds: matches(/:\/\/[^\s/:@"'`]*:[^\s/@"'`${]{3,}@/) },
  { name: 'a value for a password, key or token', finds: (line) => hasQuotedSecret(line) || hasBareSecret(line) },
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
