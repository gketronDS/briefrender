// The settings of the app with accounts. How it answers: apps/web/database-tests.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { readSignInSettings } from './app-accounts.ts';
import { parseAppArguments, runAppCommand } from './app-command.ts';
import { runCli } from './cli.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-app-accounts-'));
after(() => rm(scratch, { recursive: true }));

const GOOD = {
  BRIEFRENDER_APP_ADDRESS: 'https://app.example.com',
  BRIEFRENDER_SIGN_IN_ISSUER: 'https://sign-in.example.com',
  BRIEFRENDER_SIGN_IN_CLIENT_ID: 'client',
  BRIEFRENDER_SIGN_IN_CLIENT_SECRET: 'not-a-real-secret',
};

test('the four settings of signing in are read', () => {
  const settings = readSignInSettings(GOOD);
  assert.ok(!('problem' in settings));
  assert.equal(settings.publicAddress.origin, 'https://app.example.com');
  assert.deepEqual(settings.provider, { issuer: 'https://sign-in.example.com/', clientId: 'client', clientSecret: 'not-a-real-secret' });
});

test('a setting that is missing or unsafe is named, and its value is not repeated', () => {
  const problemWith = (changes: Record<string, string | undefined>) => {
    const settings = readSignInSettings({ ...GOOD, ...changes });
    return 'problem' in settings ? settings.problem : '';
  };
  for (const name of Object.keys(GOOD)) {
    assert.match(problemWith({ [name]: undefined }), new RegExp(`^${name} is not set`));
    assert.match(problemWith({ [name]: ' ' }), new RegExp(`^${name} is not set`));
  }
  for (const address of ['http://app.example.com', 'app.example.com', 'https://user:hidden@app.example.com', 'https://127.0.0.1', 'https://app.example.com/path', 'https://app.example.com?x=1']) {
    const problem = problemWith({ BRIEFRENDER_APP_ADDRESS: address });
    assert.match(problem, /^BRIEFRENDER_APP_ADDRESS must/, address);
    assert.ok(!problem.includes('hidden'));
  }
  assert.match(problemWith({ BRIEFRENDER_SIGN_IN_ISSUER: 'http://sign-in.example.com' }), /^BRIEFRENDER_SIGN_IN_ISSUER must/);
});

test('the app has no sign-in unless it is asked for, and one way at a time', () => {
  assert.equal(parseAppArguments([])?.signIn, null);
  assert.equal(parseAppArguments(['--sign-in'])?.signIn, 'real');
  assert.equal(parseAppArguments(['--pretend-sign-in'])?.signIn, 'pretend');
  assert.equal(parseAppArguments(['--sign-in', '--pretend-sign-in']), null);
});

test('with a setting missing the app does not start, not even without sign-in', async () => {
  const run = async (argv: string[], env: Record<string, string>): Promise<[number, string]> => {
    let stderr = '';
    const io = { stdout: { write: () => true }, stderr: { write: (text: string) => (stderr += text) !== '' } };
    const noNetwork = async () => assert.fail('no network');
    return [await runAppCommand([join(scratch, 'videos'), ...argv], io, { env, fetch: noNetwork }, runCli), stderr];
  };
  const [withoutSettings, settingsProblem] = await run(['--sign-in'], {});
  assert.equal(withoutSettings, 1);
  assert.match(settingsProblem, /BRIEFRENDER_APP_ADDRESS is not set/);
  const [withoutDatabase, databaseProblem] = await run(['--sign-in'], GOOD);
  assert.equal(withoutDatabase, 1);
  assert.match(databaseProblem, /BRIEFRENDER_DATABASE_URL is not set/);
  assert.equal((await run(['--pretend-sign-in'], {}))[0], 1);
  assert.match((await run(['--pretend-sign-in', '--port', '0'], {}))[1], /needs a port of its own/);
});
