import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { readSettings } from './settings.ts';

const DATABASE = { BRIEFRENDER_DATABASE_URL: 'postgresql://localhost/briefrender' };
const REAL = { ...DATABASE, BRIEFRENDER_EMAIL: 'resend', RESEND_API_KEY: 'test-key-not-real', BRIEFRENDER_EMAIL_FROM: 'Briefrender <hello@example.com>' };
const SECRET = `whsec_${Buffer.from('not a real secret').toString('base64')}`;

function problemsOf(env: Record<string, string>): string {
  const read = readSettings(env, '/home/ada');
  return 'problems' in read ? read.problems.join('\n') : '';
}

test('without further settings mail goes to a folder, and nothing is heard from outside', () => {
  const read = readSettings(DATABASE, '/home/ada');
  assert.ok('settings' in read);
  assert.deepEqual(read.settings.email, { kind: 'folder', folder: join('/home/ada', 'briefrender-emails') });
  assert.deepEqual([read.settings.host, read.settings.port, read.settings.environment], ['127.0.0.1', 4190, 'test']);
  assert.deepEqual(read.settings.resendWebhookSecrets, []);
});

test('a key alone sends nothing: real mail has to be asked for', () => {
  const read = readSettings({ ...DATABASE, RESEND_API_KEY: 'test-key-not-real' }, '/home/ada');
  assert.ok('settings' in read);
  assert.equal(read.settings.email.kind, 'folder');
});

test('real mail needs a key and an address to send from', () => {
  assert.equal(problemsOf(REAL), '');
  assert.match(problemsOf({ ...REAL, RESEND_API_KEY: '' }), /RESEND_API_KEY/);
  for (const from of ['hello', 'Acme, Inc. <hello@example.com>', 'Briefrender <hello@example.com,>', 'a@example.com, b@example.com']) {
    assert.match(problemsOf({ ...REAL, BRIEFRENDER_EMAIL_FROM: from }), /BRIEFRENDER_EMAIL_FROM/);
  }
  assert.equal(problemsOf({ ...REAL, BRIEFRENDER_EMAIL_FROM: '"Acme, Inc." <hello@example.com>' }), '');
});

test('two webhook secrets may stand side by side while one replaces the other', () => {
  const read = readSettings({ ...REAL, RESEND_WEBHOOK_SECRET: `${SECRET}  ${SECRET}` }, '/home/ada');
  assert.ok('settings' in read);
  assert.deepEqual(read.settings.resendWebhookSecrets, [SECRET, SECRET]);
});

test('names every setting that is wrong at once, and never its value', () => {
  const problems = problemsOf({ BRIEFRENDER_DATABASE_URL: 'mysql://ada:hunter2@host', BRIEFRENDER_EMAIL: 'pigeon', BRIEFRENDER_MESSAGES_PORT: '99999', BRIEFRENDER_ENVIRONMENT: 'prod', RESEND_WEBHOOK_SECRET: 'whsec_%%hunter2' });
  for (const name of ['BRIEFRENDER_DATABASE_URL', 'BRIEFRENDER_EMAIL', 'BRIEFRENDER_MESSAGES_PORT', 'BRIEFRENDER_ENVIRONMENT', 'RESEND_WEBHOOK_SECRET']) {
    assert.match(problems, new RegExp(name));
  }
  assert.doesNotMatch(problems, /hunter2/);
});
