// Makes up the passwords and keys of a new Langfuse server, once:
//
//   node infra/langfuse/make-env.ts
//
// It writes two files beside itself. Git ignores both, and only you can read them:
//   .env      for docker-compose.yml: the server's passwords, and the first project's keys
//   .env.cli  for the `plan` command: the server's address and the project's keys only
//
// The databases take their passwords when they first start and keep them, so new passwords
// would lock the server out of its own data. That is why a file is never overwritten.
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const SERVER_FILE = '.env';
const CLI_FILE = '.env.cli';
const SERVER_ADDRESS = 'http://localhost:3000';
// example.com is reserved for examples, so this reaches nobody. It is only a sign-in name.
const SIGN_IN_EMAIL = 'owner@example.com';

// 32 random bytes as 64 letters and digits, which need no quoting anywhere.
function randomSecret(): string {
  return randomBytes(32).toString('hex');
}

function envText(comment: string, values: Record<string, string>): string {
  const lines = Object.entries(values).map(([name, value]) => `${name}=${value}`);
  return [`# ${comment}`, ...lines, ''].join('\n');
}

async function writeNewFile(path: string, text: string): Promise<void> {
  try {
    // 'wx' fails if the file has appeared since makeEnvFiles looked; 0o600 lets only its
    // owner read it (Windows ignores the mode).
    await writeFile(path, text, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    // Half a file, from a full disk, would stop every later run. One that somebody else
    // made is left alone.
    const isSomebodyElses = error instanceof Error && 'code' in error && error.code === 'EEXIST';
    if (!isSomebodyElses) {
      await rm(path, { force: true });
    }
    throw error;
  }
}

export async function makeEnvFiles(folder: string): Promise<'written' | 'exists'> {
  const serverPath = join(folder, SERVER_FILE);
  const cliPath = join(folder, CLI_FILE);
  if (existsSync(serverPath) || existsSync(cliPath)) {
    return 'exists';
  }

  // Langfuse accepts only keys that begin like this.
  const publicKey = `pk-lf-${randomUUID()}`;
  const secretKey = `sk-lf-${randomSecret()}`;
  const serverValues = {
    POSTGRES_PASSWORD: randomSecret(),
    CLICKHOUSE_PASSWORD: randomSecret(),
    MINIO_ROOT_PASSWORD: randomSecret(),
    REDIS_AUTH: randomSecret(),
    SALT: randomSecret(),
    // Must be exactly 64 hexadecimal characters.
    ENCRYPTION_KEY: randomSecret(),
    NEXTAUTH_SECRET: randomSecret(),
    LANGFUSE_INIT_PROJECT_PUBLIC_KEY: publicKey,
    LANGFUSE_INIT_PROJECT_SECRET_KEY: secretKey,
    LANGFUSE_INIT_USER_EMAIL: SIGN_IN_EMAIL,
    LANGFUSE_INIT_USER_PASSWORD: randomSecret(),
  };
  const cliValues = {
    LANGFUSE_BASE_URL: SERVER_ADDRESS,
    LANGFUSE_PUBLIC_KEY: publicKey,
    LANGFUSE_SECRET_KEY: secretKey,
  };

  await writeNewFile(serverPath, envText('Passwords of the Langfuse server. Keep this file to yourself.', serverValues));
  try {
    await writeNewFile(cliPath, envText('Lets the plan command send its traces. Keep this file to yourself.', cliValues));
  } catch (error) {
    // Without its partner the first file is of no use, and would stop the next try.
    await rm(serverPath);
    throw error;
  }
  return 'written';
}

// True when this file is the command that was started, not when the tests import it.
const startedFile = process.argv[1];
const isTheCommand = startedFile !== undefined && realpathSync(startedFile) === import.meta.filename;
if (isTheCommand) {
  // Another folder may be named, which the tests use.
  const folder = resolve(process.argv[2] ?? import.meta.dirname);
  if ((await makeEnvFiles(folder)) === 'written') {
    console.log(`Wrote ${SERVER_FILE} and ${CLI_FILE} in ${folder}. No secret is shown here.`);
    console.log(`Sign in at ${SERVER_ADDRESS} as ${SIGN_IN_EMAIL}; the password is LANGFUSE_INIT_USER_PASSWORD in ${SERVER_FILE}.`);
  } else {
    console.error(`Nothing was changed: ${SERVER_FILE} or ${CLI_FILE} is already in ${folder}.`);
    process.exitCode = 1;
  }
}
