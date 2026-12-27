import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOT_RECORDED_LINE, readTracingSettings } from './langfuse-setup.ts';

const ON = {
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

const OPT_OUT_HINT = 'To run without tracking, add --no-tracking or set BRIEFRENDER_TRACKING=off.';

test('with nothing set up the run goes on unrecorded, and says so in one line', () => {
  for (const env of [{}, { LANGFUSE_BASE_URL: 'http://localhost:3000' }, { LANGFUSE_PUBLIC_KEY: '', LANGFUSE_SECRET_KEY: '' }]) {
    assert.deepEqual(readTracingSettings(env), { kind: 'not-set-up' });
  }
  assert.equal(
    NOT_RECORDED_LINE,
    'Nothing is recorded about this run: no tracking server is set up. docs/tracing-with-langfuse.md shows how to set up your own. To turn tracking off, add --no-tracking or set BRIEFRENDER_TRACKING=off.',
  );
});

test('BRIEFRENDER_TRACKING turns tracking off in any common spelling, whatever else is set', () => {
  const halfMade = { LANGFUSE_SECRET_KEY: 'secret-not-real' };
  const cloud = { ...ON, LANGFUSE_BASE_URL: 'https://cloud.langfuse.com' };
  for (const value of ['off', 'OFF', 'Off', '0', 'false', 'False', 'no', 'NO', ' off ']) {
    for (const env of [{}, ON, halfMade, cloud]) {
      assert.deepEqual(readTracingSettings({ ...env, BRIEFRENDER_TRACKING: value }), { kind: 'off' }, value);
    }
  }
});

test('BRIEFRENDER_TRACKING may also say that tracking is on, which it is anyway', () => {
  for (const value of ['', 'on', 'ON', '1', 'true', 'yes']) {
    assert.equal(readTracingSettings({ ...ON, BRIEFRENDER_TRACKING: value }).kind, 'on', value);
    assert.equal(readTracingSettings({ BRIEFRENDER_TRACKING: value }).kind, 'not-set-up', value);
  }
});

test('a BRIEFRENDER_TRACKING value that is not understood is refused, not taken as on', () => {
  for (const env of [{}, ON]) {
    assert.deepEqual(refusalOf({ ...env, BRIEFRENDER_TRACKING: 'offf' }), {
      code: 'unknown_tracking_value',
      message: 'BRIEFRENDER_TRACKING is set to a value that is not understood. Set it to off to turn tracking off, or unset it.',
    });
  }
});

test('DO_NOT_TRACK turns tracking off, also when BRIEFRENDER_TRACKING says on', () => {
  for (const value of ['1', 'true', 'yes', 'anything']) {
    assert.deepEqual(readTracingSettings({ ...ON, DO_NOT_TRACK: value }), { kind: 'off' }, value);
  }
  assert.deepEqual(readTracingSettings({ ...ON, DO_NOT_TRACK: '1', BRIEFRENDER_TRACKING: 'on' }), { kind: 'off' });
  for (const value of ['', '0', 'false']) {
    assert.equal(readTracingSettings({ ...ON, DO_NOT_TRACK: value }).kind, 'on', value);
  }
});

test('both keys give the settings, without content unless it is asked for', () => {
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

test("with no address the traces go to the owner's own machine, never to a cloud", () => {
  const { LANGFUSE_BASE_URL: _removed, ...withoutBaseUrl } = ON;
  // Other names Langfuse's libraries know are not read.
  const otherNames = { LANGFUSE_BASEURL: 'https://cloud.langfuse.com', LANGFUSE_HOST: 'https://cloud.langfuse.com' };
  for (const env of [withoutBaseUrl, { ...ON, LANGFUSE_BASE_URL: '' }, { ...withoutBaseUrl, ...otherNames }]) {
    const decision = readTracingSettings(env);
    assert.ok(decision.kind === 'on');
    assert.equal(decision.settings.baseUrl, 'http://localhost:3000');
  }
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
    // Refused with or without keys: the person has begun a setup, and it cannot work.
    for (const env of [ON, {}]) {
      assert.deepEqual(refusalOf({ ...env, LANGFUSE_BASE_URL: badUrl }), {
        code: 'base_url_invalid',
        message: `LANGFUSE_BASE_URL must be a plain http:// or https:// address with no user name, password, ? or # in it. ${OPT_OUT_HINT}`,
      });
    }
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
      message: `LANGFUSE_BASE_URL points at Langfuse's cloud, not at a server of your own. Use your own server's address, or set BRIEFRENDER_TRACING_ALLOW_CLOUD=1 to send traces to the cloud on purpose. ${OPT_OUT_HINT}`,
    });
    assert.equal(refusalOf({ ...env, BRIEFRENDER_TRACING_ALLOW_CLOUD: 'no' }).code, 'cloud_not_allowed');
    assert.equal(readTracingSettings({ ...env, BRIEFRENDER_TRACING_ALLOW_CLOUD: '1' }).kind, 'on');
  }
  assert.equal(readTracingSettings({ ...ON, LANGFUSE_BASE_URL: 'https://notlangfuse.com' }).kind, 'on');
});

test('a key with a character no key has is refused by name, without being shown', () => {
  for (const name of ['LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY']) {
    for (const badKey of ['two\nlines', 'zero\u200bwidth', 'with space', 'smart\u2019quote', 'end\r']) {
      assert.deepEqual(refusalOf({ ...ON, [name]: badKey }), {
        code: 'key_invalid',
        message: `${name} holds a space, a line break or another character that no key has. Copy the key again. ${OPT_OUT_HINT}`,
      });
      assert.equal(readTracingSettings({ ...ON, [name]: badKey, BRIEFRENDER_TRACKING: 'off' }).kind, 'off');
    }
  }
});

test('one key without the other is refused by name', () => {
  const keyNames = ['LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY'] as const;
  for (const [missing, present] of [keyNames, keyNames.toReversed()]) {
    assert.deepEqual(refusalOf({ ...ON, [missing!]: '' }), {
      code: 'key_missing',
      message: `${present} is set but ${missing} is not, and tracking needs both. ${OPT_OUT_HINT}`,
    });
  }
});
