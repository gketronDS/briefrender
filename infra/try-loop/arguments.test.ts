import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_BRANCHES, parseTryArguments } from './arguments.ts';
import { gitEnvironment, installEnvironment, pageEnvironment } from './environment.ts';

test('a relative folder starts from where the user typed the command', () => {
  assert.deepEqual(parseTryArguments(['videos/first'], '/home/me'), { folder: '/home/me/videos/first', branches: DEFAULT_BRANCHES, port: 4180 });
  assert.deepEqual(parseTryArguments(['/a b/c', '--branch', 'x/y', '--port', '5000'], '/home/me'), { folder: '/a b/c', branches: ['x/y'], port: 5000 });
});

test('without a folder there is none', () => {
  assert.equal(parseTryArguments([], '/home/me')?.folder, null);
});

for (const argv of [[''], ['a', 'b'], ['a', '--port', '0'], ['a', '--port', '65536'], ['a', '--port', '1e3'], ['a', '--force'], ['a', '--branch', '-x'], ['a', '--branch']]) {
  test(`bad usage: ${JSON.stringify(argv)}`, () => {
    assert.equal(parseTryArguments(argv, '/home/me'), null);
  });
}

test('only listed variables reach the page; proxies reach npm only; no GIT_ variable reaches Git', () => {
  const env = { PATH: '/bin', LC_ALL: 'C', ANTHROPIC_API_KEY: 'k', GITHUB_TOKEN: 'k', NODE_OPTIONS: '--x', npm_config_prefix: '/x', https_proxy: 'p', GIT_DIR: '/x' };
  assert.deepEqual(pageEnvironment(env), { PATH: '/bin', LC_ALL: 'C' });
  assert.deepEqual(installEnvironment(env), { PATH: '/bin', LC_ALL: 'C', https_proxy: 'p' });
  assert.equal(gitEnvironment(env).GIT_DIR, undefined);
  assert.equal(gitEnvironment(env).GIT_TERMINAL_PROMPT, '0');
});
