import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findSecrets } from './secret-text.ts';

test('common forms of keys and passwords are found, and named without showing them', () => {
  // Made up, and put together here so that no scanner takes this file for a leak.
  const cases: [string, string][] = [
    ['-----BEGIN RSA PRIVATE ' + 'KEY-----', 'a private key'],
    ['const client = new Client("sk-' + 'a'.repeat(24) + '");', 'a key or token'],
    ['aws = AKIA' + 'ABCDEFGHIJKLMNOP', 'a key or token'],
    ['git clone with ghp_' + 'x'.repeat(30), 'a key or token'],
    ['Authorization: Bearer ' + 'abc.def.ghi.jkl', 'a token after "Bearer"'],
    ['postgres://admin:' + 'hunter22@db.example.com/shop', 'a password in an address'],
    ['const password = "hunter22";', 'a value for a password, key or token'],
    ["  'apiKey': 'not-a-real-one',", 'a value for a password, key or token'],
    ['client_secret="not-a-real-one"', 'a value for a password, key or token'],
    ['export DB_PASSWORD=hunter22', 'a value for a password, key or token'],
    ['db_password: hunter22', 'a value for a password, key or token'],
    ['const id = "0123456789abcdef0123";', 'a long value that may be a key'],
    ['MIIEpAIBAAKCAQEA1234abcdEFGH5678ijklMNOP', 'a long value that may be a key'],
  ];
  for (const [line, name] of cases) {
    assert.deepEqual(findSecrets(['', line]), [{ line: 2, name }], name);
  }
});

test('ordinary code that only names a password or a token is not refused', () => {
  const lines = [
    'const password = readPassword();',
    'const token = process.env.TOKEN;',
    'const token = tokens.next().value;',
    'function login(user: string, password: string): Promise<Session> {',
    'const header = `Bearer ${token}`;',
    'const url = `postgres://${user}:${password}@${host}/shop`;',
    'const key = `order-${order.id}`;',
    'if (password === "") return;',
    'import { averageSalesByRegionAndCustomer } from "./reports/average-sales-by-region.ts";',
    'secret: string;',
    'http://localhost:3000/a@b',
  ];
  for (const line of lines) {
    assert.deepEqual(findSecrets([line]), [], line);
  }
});

test('a very long line is searched in little time', () => {
  const started = performance.now();
  findSecrets(['password '.repeat(20_000), 'a'.repeat(200_000), '"'.repeat(100_000), 'token='.repeat(30_000)]);
  assert.ok(performance.now() - started < 2_000);
});
