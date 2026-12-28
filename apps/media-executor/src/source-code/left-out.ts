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
  '.vault-token', '.s3cfg', '.bash_history', '.zsh_history', '.python_history', '.node_repl_history', '.psql_history',
  'credentials', 'auth.json', 'local.settings.json', 'kubeconfig', 'rclone.conf', 'passwords', 'password', 'token', 'tokens',
]);
const SECRET_FILE_PATTERNS: readonly RegExp[] = [
  // .env, .env.local, production.env, .envrc, env.production
  /^\.env/,
  /\.env$/,
  /^env\.(local|dev|development|test|staging|prod|production)$/,
  /\.(pem|crt|cer|der|key|p8|p12|pfx|jks|keystore|kdbx|ppk|gpg|asc|tfstate|tfvars)(\.|$)/,
  /^id_(rsa|dsa|ecdsa|ed25519)/,
  // credentials.json, client_secret_1.json, service-account.yaml; code such as secrets.ts is
  // left in, and its picked lines are searched for keys.
  /(credential|secret|password|token|service[-_]?account|firebase-adminsdk).*\.(json|ya?ml|toml|ini|cfg|conf|txt|csv|xml|properties)$/,
];

export function namesSecretFolder(folderNames: readonly string[]): boolean {
  return folderNames.some((name) => SECRET_FOLDERS.has(name.toLowerCase()));
}

// `path` is relative to the source folder, with '/' separators.
export function reasonToLeaveOut(path: string, excludedPaths: readonly string[]): LeftOutReason | null {
  // Lower case throughout, because some disks take '.ENV' and '.env' for the same file.
  const lowerPath = path.toLowerCase();
  if (excludedPaths.map((excluded) => excluded.toLowerCase()).some((excluded) => lowerPath === excluded || lowerPath.startsWith(`${excluded}/`))) {
    return 'excluded by you';
  }
  const parts = lowerPath.split('/');
  // '.npmrc.bak' and 'prod.env~' hold what the file itself holds.
  const fileName = (parts.at(-1) ?? '').replace(/(\.(bak|old|orig|save|swp|copy)|~)$/, '');
  if (namesSecretFolder(parts) || SECRET_FILES.has(fileName) || SECRET_FILE_PATTERNS.some((pattern) => pattern.test(fileName))) {
    return 'may hold secrets';
  }
  return parts.some((part) => TOOL_FOLDERS.has(part)) ? 'made by a tool' : null;
}
