import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOT_RECORDED_LINE, readTracingSettings } from './langfuse-setup.ts';

const ON = {
  LANGFUSE_BASE_URL: 'http://localhost:3000',
  LANGFUSE_PUBLIC_KEY: 'public-not-real',
  LANGFUSE_SECRET_KEY: 'secret-not-real',
};

const TRACKING_ON = { kind: 'on' } as const;

function refusalOf(env: Record<string, string>) {
  const decision = readTracingSettings(env, TRACKING_ON);
  assert.equal(decision.kind, 'refused', JSON.stringify(env));
  assert.ok(decision.kind === 'refused');
  return decision.refusal;
}

const OPT_OUT_HINT = 'To turn tracking off, run: npm run cli -- tracking off';

test('with nothing set up the run goes on unrecorded, and says so in one line', () => {
  for (const env of [{}, { LANGFUSE_BASE_URL: 'http://localhost:3000' }, { LANGFUSE_PUBLIC_KEY: '', LANGFUSE_SECRET_KEY: '' }]) {
    assert.deepEqual(readTracingSettings(env, TRACKING_ON), { kind: 'not-set-up' });
  }
  assert.equal(
    NOT_RECORDED_LINE,
    'Nothing is recorded about this run: no tracking server is set up. docs/tracing-with-langfuse.md shows how to set up your own. To turn tracking off, run: npm run cli -- tracking off',
  );
});

test('a choice of "off" wins, whatever else is set', () => {
  const halfMade = { LANGFUSE_SECRET_KEY: 'secret-not-real' };
  const cloud = { ...ON, LANGFUSE_BASE_URL: 'https://cloud.langfuse.com' };
  for (const env of [{}, ON, halfMade, cloud, { ...ON, BRIEFRENDER_TRACKING: 'off' }]) {
    assert.deepEqual(readTracingSettings(env, { kind: 'off' }), { kind: 'off' });
  }
});

test('a choice that cannot be read is refused, not taken as on', () => {
  const choice = { kind: 'unreadable', message: 'The file is damaged.' } as const;
  for (const env of [{}, ON]) {
    const refusal = { code: 'choice_not_known', message: 'The file is damaged.' };
    assert.deepEqual(readTracingSettings(env, choice), { kind: 'refused', refusal });
  }
});

test('without a home folder only a run that would be recorded is refused', () => {
  const choice = { kind: 'no-home', message: 'No home folder.' } as const;
  assert.deepEqual(readTracingSettings({}, choice), { kind: 'not-set-up' });
  const refusal = { code: 'choice_not_known', message: 'No home folder.' };
  assert.deepEqual(readTracingSettings(ON, choice), { kind: 'refused', refusal });
});

test('BRIEFRENDER_TRACKING no longer decides anything: any value stops the run', () => {
  for (const value of ['off', '0', 'on', 'offf']) {
    for (const env of [{}, ON]) {
      assert.deepEqual(refusalOf({ ...env, BRIEFRENDER_TRACKING: value }), {
        code: 'old_variable',
        message: 'BRIEFRENDER_TRACKING is no longer used: unset it to keep tracking on, or turn tracking off for good with: npm run cli -- tracking off',
      });
    }
  }
  assert.equal(readTracingSettings({ ...ON, BRIEFRENDER_TRACKING: '' }, TRACKING_ON).kind, 'on');
});

test('both keys give the settings, without content unless it is asked for', () => {
  const settings = {
    baseUrl: 'http://localhost:3000',
    publicKey: 'public-not-real',
    secretKey: 'secret-not-real',
    includeContent: false,
  };
  assert.deepEqual(readTracingSettings(ON, TRACKING_ON), { kind: 'on', settings });
  assert.deepEqual(readTracingSettings({ ...ON, BRIEFRENDER_TRACE_CONTENT: '0' }, TRACKING_ON), { kind: 'on', settings });
  assert.deepEqual(readTracingSettings({ ...ON, BRIEFRENDER_TRACE_CONTENT: '1' }, TRACKING_ON), {
    kind: 'on',
    settings: { ...settings, includeContent: true },
  });
});

test('a base URL may have a path, and its trailing slashes are dropped', () => {
  const decision = readTracingSettings({ ...ON, LANGFUSE_BASE_URL: 'https://Tools.example.com/langfuse//' }, TRACKING_ON);
  assert.ok(decision.kind === 'on');
  assert.equal(decision.settings.baseUrl, 'https://tools.example.com/langfuse');
});

test("with no address the traces go to the owner's own machine, never to a cloud", () => {
  const { LANGFUSE_BASE_URL: _removed, ...withoutBaseUrl } = ON;
  // Other names Langfuse's libraries know are not read.
  const otherNames = { LANGFUSE_BASEURL: 'https://cloud.langfuse.com', LANGFUSE_HOST: 'https://cloud.langfuse.com' };
  for (const env of [withoutBaseUrl, { ...ON, LANGFUSE_BASE_URL: '' }, { ...withoutBaseUrl, ...otherNames }]) {
    const decision = readTracingSettings(env, TRACKING_ON);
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
    assert.equal(readTracingSettings({ ...env, BRIEFRENDER_TRACING_ALLOW_CLOUD: '1' }, TRACKING_ON).kind, 'on');
  }
  assert.equal(readTracingSettings({ ...ON, LANGFUSE_BASE_URL: 'https://notlangfuse.com' }, TRACKING_ON).kind, 'on');
});

test('a key with a character no key has is refused by name, without being shown', () => {
  for (const name of ['LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY']) {
    for (const badKey of ['two\nlines', 'zero\u200bwidth', 'with space', 'smart\u2019quote', 'end\r']) {
      assert.deepEqual(refusalOf({ ...ON, [name]: badKey }), {
        code: 'key_invalid',
        message: `${name} holds a space, a line break or another character that no key has. Copy the key again. ${OPT_OUT_HINT}`,
      });
      assert.equal(readTracingSettings({ ...ON, [name]: badKey }, { kind: 'off' }).kind, 'off');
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
