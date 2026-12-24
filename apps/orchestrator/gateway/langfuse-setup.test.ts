import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readTracingSettings } from './langfuse-setup.ts';

const ON = {
  BRIEFRENDER_TRACING: 'langfuse',
  LANGFUSE_BASE_URL: 'http://localhost:3000',
  LANGFUSE_PUBLIC_KEY: 'public-not-real',
  LANGFUSE_SECRET_KEY: 'secret-not-real',
};

function refusalOf(env: Record<string, string>) {
  const decision = readTracingSettings(env);
  assert.equal(decision.kind, 'refused', JSON.stringify(env));
  assert.ok(decision.kind === 'refused');
  return decision.refusal;
}

test('tracing is off unless BRIEFRENDER_TRACING turns it on, even with Langfuse variables set', () => {
  const { BRIEFRENDER_TRACING: _removed, ...langfuseVariables } = ON;
  assert.deepEqual(readTracingSettings({}), { kind: 'off' });
  assert.deepEqual(readTracingSettings(langfuseVariables), { kind: 'off' });
  assert.deepEqual(readTracingSettings({ ...ON, BRIEFRENDER_TRACING: '' }), { kind: 'off' });
});

test('tracing on gives the settings, without content unless it is asked for', () => {
  const settings = {
    baseUrl: 'http://localhost:3000',
    publicKey: 'public-not-real',
    secretKey: 'secret-not-real',
    includeContent: false,
  };
  assert.deepEqual(readTracingSettings(ON), { kind: 'on', settings });
  assert.deepEqual(readTracingSettings({ ...ON, BRIEFRENDER_TRACE_CONTENT: '0' }), { kind: 'on', settings });
  assert.deepEqual(readTracingSettings({ ...ON, BRIEFRENDER_TRACE_CONTENT: '1' }), {
    kind: 'on',
    settings: { ...settings, includeContent: true },
  });
});

test('a base URL may have a path, and its trailing slashes are dropped', () => {
  const decision = readTracingSettings({ ...ON, LANGFUSE_BASE_URL: 'https://Tools.example.com/langfuse//' });
  assert.ok(decision.kind === 'on');
  assert.equal(decision.settings.baseUrl, 'https://tools.example.com/langfuse');
});

test('a value other than langfuse is refused, so a typing mistake does not turn tracing off unseen', () => {
  assert.deepEqual(refusalOf({ ...ON, BRIEFRENDER_TRACING: 'Langfuse' }), {
    code: 'unknown_tracing_target',
    message: 'BRIEFRENDER_TRACING is set to something other than langfuse. Set it to langfuse, or unset it to run without tracing.',
  });
});

test('a missing base URL is refused: there is no default server', () => {
  const { LANGFUSE_BASE_URL: _removed, ...withoutBaseUrl } = ON;
  const expected = {
    code: 'base_url_missing',
    message: 'Tracing is turned on but LANGFUSE_BASE_URL is not set. Set it to the address of your own Langfuse server, for example http://localhost:3000.',
  };
  assert.deepEqual(refusalOf(withoutBaseUrl), expected);
  assert.deepEqual(refusalOf({ ...ON, LANGFUSE_BASE_URL: '' }), expected);
  // The older name Langfuse's own library falls back to is not read.
  assert.deepEqual(refusalOf({ ...withoutBaseUrl, LANGFUSE_BASEURL: 'http://localhost:3000' }), expected);
});

test('a base URL that is not a plain http or https address is refused without being shown', () => {
  const badUrls = [
    'localhost:3000',
    'ftp://example.com',
    'file:///etc',
    'not a url',
    'http://user:hunter2@example.com',
    'http://example.com/?key=hunter2',
    'http://example.com/#hunter2',
  ];
  for (const badUrl of badUrls) {
    const refusal = refusalOf({ ...ON, LANGFUSE_BASE_URL: badUrl });
    assert.deepEqual(refusal, {
      code: 'base_url_invalid',
      message: 'LANGFUSE_BASE_URL must be a plain http:// or https:// address with no user name, password, ? or # in it.',
    });
  }
});

test("Langfuse's own cloud is refused unless it is allowed on purpose", () => {
  const cloudUrls = [
    'https://cloud.langfuse.com',
    'https://us.cloud.langfuse.com/',
    'https://langfuse.com',
    'https://CLOUD.Langfuse.COM',
    'https://cloud.langfuse.com.',
    'https://cloud.langfuse.com..',
    'https://langfuse.com...',
    'https://cloud.langfuse%2Ecom',
  ];
  for (const cloudUrl of cloudUrls) {
    const env = { ...ON, LANGFUSE_BASE_URL: cloudUrl };
    assert.deepEqual(refusalOf(env), {
      code: 'cloud_not_allowed',
      message:
        "LANGFUSE_BASE_URL points at Langfuse's cloud, not at a server of your own. Use your own server's address, or set BRIEFRENDER_TRACING_ALLOW_CLOUD=1 to send traces to the cloud on purpose.",
    });
    assert.equal(refusalOf({ ...env, BRIEFRENDER_TRACING_ALLOW_CLOUD: 'no' }).code, 'cloud_not_allowed');
    assert.equal(readTracingSettings({ ...env, BRIEFRENDER_TRACING_ALLOW_CLOUD: '1' }).kind, 'on');
  }
  assert.equal(readTracingSettings({ ...ON, LANGFUSE_BASE_URL: 'https://notlangfuse.com' }).kind, 'on');
});

test('a missing key is refused by name', () => {
  for (const name of ['LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY']) {
    assert.deepEqual(refusalOf({ ...ON, [name]: '' }), {
      code: 'key_missing',
      message: `Tracing is turned on but ${name} is not set. Create a project on your Langfuse server and copy its keys.`,
    });
  }
});
