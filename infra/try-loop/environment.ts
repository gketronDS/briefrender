// Which environment variables the programs started by the loop may see.
//
// The page's code arrives by itself, so it must not be handed a key that can spend money. Only
// the names below pass, so a key nobody thought of stays out too. This is not a sandbox: the
// page runs as the user and could read the user's files.
const PAGE_VARIABLES = new Set([
  'PATH', 'HOME', 'TMPDIR', 'LANG', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'TZ', 'XDG_CONFIG_HOME', 'DO_NOT_TRACK',
]);
// npm may need these to reach its registry from an office network. They can hold a password, so
// the page does not get them.
const NETWORK_VARIABLES = new Set(['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE']);

function variablesWhere(env: NodeJS.ProcessEnv, mayPass: (name: string) => boolean): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => mayPass(name)));
}

export function pageEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return variablesWhere(env, (name) => PAGE_VARIABLES.has(name) || name.startsWith('LC_'));
}

export function installEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // The proxy names are used in capitals and in small letters.
  const network = variablesWhere(env, (name) => NETWORK_VARIABLES.has(name.toUpperCase()));
  return { ...pageEnvironment(env), ...network };
}

// Variables such as GIT_DIR and GIT_WORK_TREE would send Git to another repository or folder.
export function gitEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...variablesWhere(env, (name) => !name.startsWith('GIT_')),
    // Fail instead of asking for a password nobody is there to type.
    GIT_TERMINAL_PROMPT: '0',
    // `git status` then does not write to the index, where it could get in the user's way.
    GIT_OPTIONAL_LOCKS: '0',
  };
}
