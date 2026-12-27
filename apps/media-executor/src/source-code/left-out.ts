// Which files of a source folder are never read, judged by their names alone. The lists err
// towards leaving out: a file that was wrongly left out is noticed, a key in a video is not.

export type LeftOutReason = 'may hold secrets' | 'made by a tool' | 'excluded by you' | 'a symbolic link' | 'not an ordinary file' | 'name cannot be used';

const SECRET_FOLDERS: ReadonlySet<string> = new Set(['.aws', '.azure', '.docker', '.gcloud', '.gnupg', '.kube', '.ssh', 'secrets', '.secrets']);
const TOOL_FOLDERS: ReadonlySet<string> = new Set([
  '.git', '.hg', '.svn', 'node_modules', 'bower_components', 'vendor', 'dist', 'build', 'out', 'target', 'coverage',
  '.next', '.nuxt', '.cache', '.terraform', '.venv', 'venv', '__pycache__', '.tox', '.gradle', '.idea', '.vscode',
]);
const SECRET_FILES: ReadonlySet<string> = new Set([
  '.netrc', '_netrc', '.npmrc', '.yarnrc', '.yarnrc.yml', '.pypirc', '.htpasswd', '.pgpass', '.my.cnf', '.git-credentials', '.dockercfg',
]);
const SECRET_FILE_PATTERNS: readonly RegExp[] = [
  // .env, .env.local, production.env, .envrc
  /^\.env/,
  /\.env$/,
  /\.(pem|key|p8|p12|pfx|jks|keystore|kdbx|ppk|gpg|asc|tfstate|tfvars)(\.|$)/,
  /^id_(rsa|dsa|ecdsa|ed25519)/,
  // credentials.json, client_secret_1.json, service-account.yaml; code such as secrets.ts is
  // left in, and its picked lines are searched for keys.
  /(credential|secret|service[-_]?account).*\.(json|ya?ml|toml|ini|cfg|conf|txt|xml|properties)$/,
];

// `path` is relative to the source folder, with '/' separators.
export function reasonToLeaveOut(path: string, excludedPaths: readonly string[]): LeftOutReason | null {
  if (excludedPaths.some((excluded) => path === excluded || path.startsWith(`${excluded}/`))) {
    return 'excluded by you';
  }
  // Lower case, because some disks take '.ENV' and '.env' for the same file.
  const parts = path.toLowerCase().split('/');
  const fileName = parts.at(-1) ?? '';
  if (parts.some((part) => SECRET_FOLDERS.has(part)) || SECRET_FILES.has(fileName) || SECRET_FILE_PATTERNS.some((pattern) => pattern.test(fileName))) {
    return 'may hold secrets';
  }
  return parts.some((part) => TOOL_FOLDERS.has(part)) ? 'made by a tool' : null;
}
